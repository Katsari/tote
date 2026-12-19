export default defineAppConfig({
  ui: {
    colors: {
      primary: 'mauve',
      neutral: 'zinc',
    },
    button: {
      slots: {
        base: 'cursor-pointer font-medium transition-colors duration-150',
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
