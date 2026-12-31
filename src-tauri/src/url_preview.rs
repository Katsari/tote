use std::collections::HashMap;
use std::io::Read;
use std::net::{IpAddr, ToSocketAddrs};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::error::{ToteError, ToteResult};

const MAX_HTML_BYTES: usize = 64 * 1024;
const MAX_CACHE_ENTRIES: usize = 128;
const FETCH_TIMEOUT_SECS: u64 = 4;
const MAX_REDIRECT_HOPS: usize = 3;

const SENSITIVE_QUERY_KEYS: &[&str] = &[
    "token",
    "access_token",
    "id_token",
    "auth",
    "apikey",
    "api_key",
    "key",
    "secret",
    "password",
    "passwd",
    "sig",
    "signature",
    "code",
    "session",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlPreview {
    pub url: String,
    pub domain: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub site_name: Option<String>,
    pub skipped_reason: Option<String>,
}

fn preview_cache() -> &'static Mutex<HashMap<String, UrlPreview>> {
    static CACHE: OnceLock<Mutex<HashMap<String, UrlPreview>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn extract_host_and_query(raw: &str) -> Option<(String, String, Option<String>)> {
    let trimmed = raw.trim();
    let (scheme, rest) = trimmed.split_once("://")?;
    let scheme_lower = scheme.to_ascii_lowercase();
    if scheme_lower != "http" && scheme_lower != "https" {
        return None;
    }
    let without_fragment = rest.split('#').next().unwrap_or(rest);
    let (authority_and_path, query) = match without_fragment.split_once('?') {
        Some((before, q)) => (before, Some(q.to_string())),
        None => (without_fragment, None),
    };
    let authority = authority_and_path.split('/').next().unwrap_or("");
    if authority.is_empty() {
        return None;
    }
    Some((scheme_lower, authority.to_string(), query))
}

fn strip_port(authority: &str) -> &str {
    // Handle IPv6 bracketed host `[::1]:8080`
    if let Some(rest) = authority.strip_prefix('[')
        && let Some((host, _)) = rest.split_once(']')
    {
        return host;
    }
    authority.split(':').next().unwrap_or(authority)
}

fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

fn is_private_host(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    if lower.is_empty()
        || lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
        || lower.ends_with(".lan")
        || !lower.contains('.')
    {
        // Treat single-label hostnames and local domains as private.
        if lower.parse::<IpAddr>().is_err() {
            return true;
        }
    }

    if let Ok(ip) = lower.parse::<IpAddr>() {
        return is_private_ip(ip);
    }

    false
}

fn extract_host_and_port(raw: &str) -> Option<(String, u16)> {
    let (scheme, authority, _) = extract_host_and_query(raw)?;
    let default_port = if scheme == "https" { 443 } else { 80 };
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        let port = after
            .strip_prefix(':')
            .and_then(|p| p.parse::<u16>().ok())
            .unwrap_or(default_port);
        return Some((host.to_string(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, port_str)) if port_str.chars().all(|c| c.is_ascii_digit()) => {
            let port = port_str.parse::<u16>().unwrap_or(default_port);
            Some((host.to_string(), port))
        }
        _ => Some((authority, default_port)),
    }
}

fn verify_resolved_public_ips(raw_url: &str) -> Result<(), String> {
    let (host, port) =
        extract_host_and_port(raw_url).ok_or_else(|| "Invalid URL host".to_string())?;
    let addrs = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|_| "Could not resolve host".to_string())?;
    let mut saw_any = false;
    for addr in addrs {
        saw_any = true;
        if is_private_ip(addr.ip()) {
            return Err("Blocked redirect or DNS resolution to private IP".to_string());
        }
    }
    if !saw_any {
        return Err("Host resolved to no IP addresses".to_string());
    }
    Ok(())
}

fn resolve_redirect_url(current_url: &str, location: &str) -> Option<String> {
    let loc = location.trim();
    if loc.starts_with("http://") || loc.starts_with("https://") {
        return Some(loc.to_string());
    }
    let (scheme, authority, _) = extract_host_and_query(current_url)?;
    if loc.starts_with("//") {
        return Some(format!("{scheme}:{loc}"));
    }
    if loc.starts_with('/') {
        return Some(format!("{scheme}://{authority}{loc}"));
    }
    None
}

fn has_sensitive_query(query: Option<&str>) -> bool {
    let Some(q) = query else {
        return false;
    };
    q.split('&').any(|pair| {
        let key = pair
            .split('=')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        SENSITIVE_QUERY_KEYS.contains(&key.as_str())
    })
}

pub fn validate_public_url(raw: &str) -> Result<(String, String), String> {
    let (_, authority, query) =
        extract_host_and_query(raw).ok_or_else(|| "Unsupported URL scheme".to_string())?;
    if authority.contains('@') {
        return Err("Skipped URL with embedded credentials".to_string());
    }
    let host = strip_port(&authority);
    if is_private_host(host) {
        return Err("Skipped local or private network URL".to_string());
    }
    if has_sensitive_query(query.as_deref()) {
        return Err("Skipped URL with sensitive query parameters".to_string());
    }
    let domain = host
        .trim()
        .to_ascii_lowercase()
        .strip_prefix("www.")
        .map(str::to_string)
        .unwrap_or_else(|| host.trim().to_ascii_lowercase());
    Ok((raw.trim().to_string(), domain))
}

fn decode_html_entities(raw: &str) -> String {
    let decoded = raw
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&#x27;", "'")
        .replace("&#x2F;", "/");
    decoded
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string()
}

fn truncate_clean(s: &str, max_chars: usize) -> String {
    let count = s.chars().count();
    if count <= max_chars {
        s.to_string()
    } else {
        let prefix: String = s.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{}…", prefix.trim_end())
    }
}

fn extract_meta_content(html: &str, key: &str) -> Option<String> {
    static META_TAG_RE: OnceLock<Regex> = OnceLock::new();
    let tag_re = META_TAG_RE.get_or_init(|| Regex::new(r"(?is)<meta\b[^>]*>").unwrap());
    let key_lower = key.to_ascii_lowercase();

    for m in tag_re.find_iter(html) {
        let tag = m.as_str();
        let name = extract_attr(tag, "property").or_else(|| extract_attr(tag, "name"));
        if name.as_deref().map(str::to_ascii_lowercase).as_deref() == Some(key_lower.as_str())
            && let Some(content) = extract_attr(tag, "content")
        {
            let cleaned = decode_html_entities(&content);
            if !cleaned.is_empty() {
                return Some(cleaned);
            }
        }
    }
    None
}

fn extract_attr(tag: &str, attr: &str) -> Option<String> {
    let pattern = format!(
        r#"(?is)\b{}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#,
        regex::escape(attr)
    );
    let re = Regex::new(&pattern).ok()?;
    let caps = re.captures(tag)?;
    caps.get(1)
        .or_else(|| caps.get(2))
        .or_else(|| caps.get(3))
        .map(|m| m.as_str().to_string())
}

fn extract_title_tag(html: &str) -> Option<String> {
    static TITLE_RE: OnceLock<Regex> = OnceLock::new();
    let re = TITLE_RE.get_or_init(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").unwrap());
    let caps = re.captures(html)?;
    let cleaned = decode_html_entities(caps.get(1)?.as_str());
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

pub fn parse_html_metadata(url: &str, domain: &str, html: &str) -> UrlPreview {
    let title = extract_meta_content(html, "og:title")
        .or_else(|| extract_meta_content(html, "twitter:title"))
        .or_else(|| extract_title_tag(html))
        .map(|s| truncate_clean(&s, 120));

    let description = extract_meta_content(html, "og:description")
        .or_else(|| extract_meta_content(html, "twitter:description"))
        .or_else(|| extract_meta_content(html, "description"))
        .map(|s| truncate_clean(&s, 200));

    let site_name = extract_meta_content(html, "og:site_name").map(|s| truncate_clean(&s, 60));

    UrlPreview {
        url: url.to_string(),
        domain: domain.to_string(),
        title,
        description,
        site_name,
        skipped_reason: None,
    }
}

pub(crate) fn build_rustls_tls_config() -> ureq::tls::TlsConfig {
    // Reuse `ring` (already in Cargo.lock) so Linux binaries do not link OpenSSL
    // and Windows builds do not require aws-lc-sys's cmake/nasm toolchain.
    #[allow(deprecated)]
    let provider = std::sync::Arc::new(rustls::crypto::ring::default_provider());
    ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::Rustls)
        .root_certs(ureq::tls::RootCerts::PlatformVerifier)
        .unversioned_rustls_crypto_provider(provider)
        .build()
}

fn build_http_agent() -> ureq::Agent {
    let config = ureq::Agent::config_builder()
        .tls_config(build_rustls_tls_config())
        .timeout_connect(Some(Duration::from_secs(FETCH_TIMEOUT_SECS)))
        .timeout_global(Some(Duration::from_secs(FETCH_TIMEOUT_SECS)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build();
    config.into()
}

pub fn fetch_url_preview(raw_url: &str) -> ToteResult<UrlPreview> {
    let trimmed = raw_url.trim();
    if let Ok(cache) = preview_cache().lock()
        && let Some(hit) = cache.get(trimmed)
    {
        return Ok(hit.clone());
    }

    let (mut current_url, mut domain) = match validate_public_url(trimmed) {
        Ok(pair) => pair,
        Err(reason) => {
            let fallback_domain = extract_host_and_query(trimmed)
                .map(|(_, auth, _)| strip_port(&auth).to_ascii_lowercase())
                .unwrap_or_default();
            return Ok(UrlPreview {
                url: trimmed.to_string(),
                domain: fallback_domain,
                title: None,
                description: None,
                site_name: None,
                skipped_reason: Some(reason),
            });
        }
    };

    let agent = build_http_agent();
    let mut final_response = None;

    for _hop in 0..=MAX_REDIRECT_HOPS {
        if let Err(reason) = verify_resolved_public_ips(&current_url) {
            return Ok(UrlPreview {
                url: trimmed.to_string(),
                domain,
                title: None,
                description: None,
                site_name: None,
                skipped_reason: Some(reason),
            });
        }

        let response = agent
            .get(&current_url)
            .header("User-Agent", "Mozilla/5.0 (compatible; Tote/0.1)")
            .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1")
            .call()
            .map_err(|err| {
                ToteError::InvalidInput(format!("Could not fetch URL preview: {err}"))
            })?;

        let status = response.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            let Some(location) = response
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
            else {
                final_response = Some(response);
                break;
            };
            let Some(next_raw) = resolve_redirect_url(&current_url, location) else {
                return Ok(UrlPreview {
                    url: trimmed.to_string(),
                    domain,
                    title: None,
                    description: None,
                    site_name: None,
                    skipped_reason: Some("Blocked unsafe redirect target".to_string()),
                });
            };
            match validate_public_url(&next_raw) {
                Ok((next_url, next_domain)) => {
                    current_url = next_url;
                    domain = next_domain;
                    continue;
                }
                Err(reason) => {
                    return Ok(UrlPreview {
                        url: trimmed.to_string(),
                        domain,
                        title: None,
                        description: None,
                        site_name: None,
                        skipped_reason: Some(reason),
                    });
                }
            }
        }

        final_response = Some(response);
        break;
    }

    let Some(response) = final_response else {
        return Ok(UrlPreview {
            url: trimmed.to_string(),
            domain,
            title: None,
            description: None,
            site_name: None,
            skipped_reason: Some("Too many redirects".to_string()),
        });
    };

    let url = current_url;

    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let preview = if !content_type.is_empty()
        && !content_type.contains("text/html")
        && !content_type.contains("application/xhtml")
    {
        UrlPreview {
            url: url.clone(),
            domain,
            title: None,
            description: None,
            site_name: None,
            skipped_reason: None,
        }
    } else {
        let mut buf = Vec::with_capacity(16 * 1024);
        let _ = response
            .into_body()
            .into_reader()
            .take(MAX_HTML_BYTES as u64)
            .read_to_end(&mut buf);
        let html = String::from_utf8_lossy(&buf);
        parse_html_metadata(&url, &domain, &html)
    };

    if let Ok(mut cache) = preview_cache().lock() {
        if cache.len() >= MAX_CACHE_ENTRIES {
            cache.clear();
        }
        cache.insert(trimmed.to_string(), preview.clone());
    }

    Ok(preview)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_private_and_sensitive_urls() {
        assert!(validate_public_url("http://localhost:3000/test").is_err());
        assert!(validate_public_url("http://127.0.0.1:8080").is_err());
        assert!(validate_public_url("http://192.168.1.10/admin").is_err());
        assert!(validate_public_url("http://10.0.0.5/internal").is_err());
        assert!(validate_public_url("https://user:pass@example.com").is_err());
        assert!(validate_public_url("https://example.com/reset?token=abc123").is_err());
        assert!(validate_public_url("ftp://example.com/file").is_err());

        let (url, domain) = validate_public_url("https://www.rust-lang.org/learn").unwrap();
        assert_eq!(url, "https://www.rust-lang.org/learn");
        assert_eq!(domain, "rust-lang.org");
    }

    #[test]
    fn parses_open_graph_and_title_metadata() {
        let html = r#"
        <html>
          <head>
            <title>Fallback Title</title>
            <meta property="og:title" content="Tote &amp; Clipboard Desk" />
            <meta name="description" content="Fast local-first clipboard shelf." />
            <meta property="og:site_name" content="Tote" />
          </head>
        </html>
        "#;
        let preview = parse_html_metadata("https://tote.dev", "tote.dev", html);
        assert_eq!(preview.title.as_deref(), Some("Tote & Clipboard Desk"));
        assert_eq!(
            preview.description.as_deref(),
            Some("Fast local-first clipboard shelf.")
        );
        assert_eq!(preview.site_name.as_deref(), Some("Tote"));
    }

    #[test]
    fn builds_rustls_http_agent_without_panicking() {
        let _agent = build_http_agent();
    }

    #[test]
    fn blocks_private_ips_and_resolves_redirects_safely() {
        assert!(is_private_ip("127.0.0.1".parse().unwrap()));
        assert!(is_private_ip("169.254.169.254".parse().unwrap()));
        assert!(is_private_ip("10.0.0.1".parse().unwrap()));
        assert!(is_private_ip("100.64.0.1".parse().unwrap()));
        assert!(is_private_ip("::1".parse().unwrap()));
        assert!(!is_private_ip("1.1.1.1".parse().unwrap()));

        assert_eq!(
            resolve_redirect_url("https://example.com/a", "/b").as_deref(),
            Some("https://example.com/b")
        );
        assert!(
            validate_public_url(
                &resolve_redirect_url("https://example.com/a", "http://127.0.0.1:8080/secret")
                    .unwrap()
            )
            .is_err()
        );
    }
}
