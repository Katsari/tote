export default defineAppConfig({
  ui: {
    colors: {
      primary: 'mauve',
      neutral: 'zinc',
    },
    icons: {
      check: 'i-coolicons-check-round',
      chevronDown: 'i-coolicons-chevron-down-round',
      chevronLeft: 'i-coolicons-chevron-left-round',
      chevronRight: 'i-coolicons-chevron-right-round',
      chevronUp: 'i-coolicons-chevron-up-round',
      close: 'i-coolicons-close-round',
      dark: 'i-coolicons-moon-round',
      external: 'i-coolicons-external-link-round',
      light: 'i-coolicons-sun-round',
      loading: 'i-coolicons-reload-round',
      minus: 'i-coolicons-minus-round',
      plus: 'i-coolicons-plus-round',
      search: 'i-coolicons-search-round',
    },
    button: {
      slots: {
        base: 'cursor-pointer font-medium transition-colors duration-150',
      },
      variants: {
        size: {
          xs: {
            leadingIcon: 'size-[18px]',
            trailingIcon: 'size-[18px]',
          },
          sm: {
            leadingIcon: 'size-[20px]',
            trailingIcon: 'size-[20px]',
          },
        },
      },
    },
    input: {
      slots: {
        // Prevent WebKitGTK from transitioning outline-color from currentColor (white flash) on focus.
        base: 'outline-transparent focus:outline-none focus-visible:outline-none',
      },
    },
    tabs: {
      slots: {
        trigger: 'cursor-pointer transition-colors duration-150',
      },
      variants: {
        size: {
          xs: {
            leadingIcon: 'size-[18px]',
          },
          sm: {
            leadingIcon: 'size-[18px]',
          },
        },
      },
    },
    kbd: {
      base: 'font-mono tabular-nums',
    },
    modal: {
      slots: {
        // Avoid -translate-x/y-1/2 subpixel blur on Linux WebKitGTK when modal dimensions are odd.
        content: 'inset-0 m-auto h-fit translate-x-0 translate-y-0',
      },
      variants: {
        transition: {
          true: {
            content: 'data-[state=open]:animate-[tote-modal-fade-in_140ms_ease-out] data-[state=closed]:animate-[tote-modal-fade-out_100ms_ease-in]',
          },
        },
      },
      compoundVariants: [
        {
          scrollable: false,
          fullscreen: false,
          class: {
            content: 'inset-0 m-auto h-fit translate-x-0 translate-y-0 max-h-[calc(100dvh-2rem)] sm:max-h-[calc(100dvh-4rem)] overflow-hidden',
          },
        },
      ],
    },
  },
})
