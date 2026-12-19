# Update URL and homepage if the upstream GitHub repository changes.
cask "tote" do
  version "0.1.0"
  # Replace with the matching checksum from SHA256SUMS.txt on each release.
  sha256 :no_check

  url "https://github.com/Katsari/tote/releases/download/v#{version}/Tote_#{version}_universal.dmg"
  name "Tote"
  desc "Fast, local-first clipboard shelf, scratchpad, and local MCP bridge"
  homepage "https://github.com/Katsari/tote"

  app "Tote.app"
  binary "#{appdir}/Tote.app/Contents/MacOS/tote-mcp"

  zap trash: [
    "~/Library/Application Support/dev.tote.desktop",
    "~/Library/Caches/dev.tote.desktop",
  ]
end
