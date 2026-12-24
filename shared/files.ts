/** Images every browser can show. Others, such as HEIC and TIFF, are kept as files to download. */
export const isShownImage = (mime: string): boolean => /^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(mime);
