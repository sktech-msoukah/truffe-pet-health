declare module 'heic-decode' {
  interface DecodedImage {
    width: number;
    height: number;
    data: Uint8ClampedArray;
  }
  interface HeicDecode {
    (input: { buffer: Uint8Array | ArrayBufferLike }): Promise<DecodedImage>;
    all(input: {
      buffer: Uint8Array | ArrayBufferLike;
    }): Promise<{ width: number; height: number; decode(): Promise<DecodedImage> }[]>;
  }
  const decode: HeicDecode;
  export default decode;
}
