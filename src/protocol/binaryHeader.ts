/**
 * DuoWatch Phase 25 - Binary Transport Header Protocol
 *
 * Fixed 16-byte header:
 * [0..1]   Magic Number: 0xD001 (2 bytes, Uint16 Big Endian)
 * [2]      Protocol Version: 0x01 (1 byte, Uint8)
 * [3]      Message Type: (1 byte, Uint8)
 * [4..7]   Generation ID: (4 bytes, Uint32 Big Endian)
 * [8..11]  Sequence Number: (4 bytes, Uint32 Big Endian)
 * [12..15] Payload Length: (4 bytes, Uint32 Big Endian)
 */

export const PROTOCOL_MAGIC = 0xd001;
export const PROTOCOL_VERSION = 0x01;
export const HEADER_SIZE = 16;

export const MessageType = {
  STREAM_OFFER: 0x01,
  STREAM_ACCEPT: 0x02,
  STREAM_REJECT: 0x03,
  STREAM_INIT_VIDEO: 0x04,
  STREAM_INIT_AUDIO: 0x05,
  SEGMENT_REQUEST: 0x06,
  SEGMENT_CHUNK: 0x07,
  SEGMENT_ACK: 0x08,
  SEEK_REQUEST: 0x09,
  BUFFER_STATUS: 0x0a,
  PLAYBACK_CONTROL: 0x0b,
  STREAM_CANCEL: 0x0c,
  STREAM_ERROR: 0x0d,
  SEGMENT_CHUNK_AUDIO: 0x0e,
} as const;

export type MessageType = (typeof MessageType)[keyof typeof MessageType];

export interface BinaryHeader {
  magic: number;
  version: number;
  messageType: MessageType;
  generationId: number;
  sequenceNumber: number;
  payloadLength: number;
}

export interface DecodedMessage {
  header: BinaryHeader;
  payload: Uint8Array;
}

/**
 * Encodes a 16-byte binary header followed by the payload data.
 */
export function encodeFrame(
  messageType: MessageType,
  generationId: number,
  sequenceNumber: number,
  payload: Uint8Array
): Uint8Array {
  const totalLength = HEADER_SIZE + payload.byteLength;
  const buffer = new ArrayBuffer(totalLength);
  const view = new DataView(buffer);

  view.setUint16(0, PROTOCOL_MAGIC, false); // Big Endian
  view.setUint8(2, PROTOCOL_VERSION);
  view.setUint8(3, messageType);
  view.setUint32(4, generationId, false);
  view.setUint32(8, sequenceNumber, false);
  view.setUint32(12, payload.byteLength, false);

  const uint8 = new Uint8Array(buffer);
  uint8.set(payload, HEADER_SIZE);
  return uint8;
}

/**
 * Encodes a text/JSON control payload into an encoded frame.
 */
export function encodeJsonFrame(
  messageType: MessageType,
  generationId: number,
  sequenceNumber: number,
  jsonData: any
): Uint8Array {
  const text = JSON.stringify(jsonData);
  const payload = new TextEncoder().encode(text);
  return encodeFrame(messageType, generationId, sequenceNumber, payload);
}

/**
 * Validates and decodes a received binary message buffer.
 * Throws informative errors for malformed or corrupted packets.
 */
export function decodeFrame(data: ArrayBuffer | Uint8Array): DecodedMessage {
  const uint8 = data instanceof Uint8Array ? data : new Uint8Array(data);

  if (uint8.byteLength < HEADER_SIZE) {
    throw new Error(
      `Malformed frame: length (${uint8.byteLength}) is less than minimum header size (${HEADER_SIZE})`
    );
  }

  const view = new DataView(uint8.buffer, uint8.byteOffset, uint8.byteLength);

  const magic = view.getUint16(0, false);
  if (magic !== PROTOCOL_MAGIC) {
    throw new Error(`Invalid protocol magic: expected 0x${PROTOCOL_MAGIC.toString(16)}, got 0x${magic.toString(16)}`);
  }

  const version = view.getUint8(2);
  if (version !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported protocol version: ${version}`);
  }

  const messageType = view.getUint8(3) as MessageType;
  const generationId = view.getUint32(4, false);
  const sequenceNumber = view.getUint32(8, false);
  const payloadLength = view.getUint32(12, false);

  const actualPayloadLength = uint8.byteLength - HEADER_SIZE;
  if (actualPayloadLength !== payloadLength) {
    throw new Error(
      `Payload length mismatch: header specifies ${payloadLength} bytes, but frame contains ${actualPayloadLength} bytes`
    );
  }

  const payload = uint8.subarray(HEADER_SIZE, HEADER_SIZE + payloadLength);

  return {
    header: {
      magic,
      version,
      messageType,
      generationId,
      sequenceNumber,
      payloadLength,
    },
    payload,
  };
}

/**
 * Helper to parse a JSON payload from a decoded frame.
 */
export function parseJsonPayload<T = any>(decoded: DecodedMessage): T {
  const text = new TextDecoder().decode(decoded.payload);
  return JSON.parse(text) as T;
}
