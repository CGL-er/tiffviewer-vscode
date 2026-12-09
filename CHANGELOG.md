# Change Log

## [0.0.7]

- Fix TIFF stacks that fail to display when LZW compression fills the dictionary.

## [0.0.6]

- Increase maximum brightness from 32x to 1024x for faint image details.
- Fix the Marketplace screenshot link to use the public image URL.

## [0.0.5]

- Respond more promptly to layer and brightness changes in high-resolution images.
- Interrupt outdated pixel conversion when a newer display request arrives.
- Release failed samples and cancel replaced loading jobs.

## [0.0.4]

- Show the first layer before the entire stack finishes loading.
- Improve loading speed and keep controls responsive while reading large stacks.
- Pause loading in hidden viewers and resume from the same progress when returning.
- Keep fast layer changes responsive and cancel loading when a comparison sample is removed.

## [0.0.3]

- Open TIFF/TIF files with the default custom editor, including uppercase extensions.
- Add files and Explorer multi-selections to the most recently active comparison viewer.
- Synchronize layer, brightness and zoom controls across multiple samples.
- Open independent viewers in new VS Code floating editor windows.
- Support macOS Command + wheel as well as Ctrl + wheel zoom.
- Support more TIFF formats, including signed integers, floating point, packed 12-bit samples and BigTIFF.
- Add per-stack, shared-comparison and data-type intensity ranges, with NoData and non-finite handling.
- Preserve RGB/alpha, image orientation and varying layer dimensions; retain legacy CCITT decoding.
- Reduce memory use for image stacks and show an error for unsupported formats.
