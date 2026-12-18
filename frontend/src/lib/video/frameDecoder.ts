export interface DecodedFrame {
  sessionId: number;
  requestId: number;
  frame: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export const FRAME_HEADER_BYTES = 20;

/**
 * Parses the binary frame protocol from `lab_frame`:
 * 5 little-endian u32 integers (session, request, frame, width, height)
 * followed by packed RGBA8 pixels in upright row order.
 */
export function decodeFramePacket(
  buffer: ArrayBuffer | ArrayBufferView,
  expectedSession: number,
  expectedRequest: number
): DecodedFrame {
  let bytes: Uint8Array;
  if (buffer instanceof ArrayBuffer) {
    bytes = new Uint8Array(buffer);
  } else {
    bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  if (bytes.byteLength < FRAME_HEADER_BYTES) {
    throw new Error(`Frame packet too small (${bytes.byteLength} bytes)`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, FRAME_HEADER_BYTES);
  const sessionId = view.getUint32(0, true);
  const requestId = view.getUint32(4, true);
  const frame = view.getUint32(8, true);
  const width = view.getUint32(12, true);
  const height = view.getUint32(16, true);

  if (sessionId !== expectedSession) {
    throw new Error(`Session mismatch: expected ${expectedSession}, got ${sessionId}`);
  }
  if (requestId !== expectedRequest) {
    throw new Error(`Request mismatch: expected ${expectedRequest}, got ${requestId}`);
  }
  if (width === 0 || height === 0) {
    throw new Error(`Invalid frame dimensions: ${width}x${height}`);
  }

  const expectedPayload = width * height * 4;
  const actualPayload = bytes.byteLength - FRAME_HEADER_BYTES;
  if (actualPayload !== expectedPayload) {
    throw new Error(
      `Frame payload length mismatch: expected ${expectedPayload}, got ${actualPayload}`
    );
  }

  const rgba = new Uint8ClampedArray(
    bytes.buffer,
    bytes.byteOffset + FRAME_HEADER_BYTES,
    expectedPayload
  );

  return { sessionId, requestId, frame, width, height, rgba };
}
