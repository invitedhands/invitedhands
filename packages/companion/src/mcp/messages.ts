import { z } from 'zod';

/** The messages of the standard, as far as we know them: JSON-RPC 2.0 and what the Model Context Protocol puts into it. */

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL = -32603;
export const UNSUPPORTED_VERSION = -32022;

export type Id = string | number;
export type Params = Record<string, unknown>;
/** Everything of a message except the version of JSON-RPC. */
export type Send = (message: Record<string, unknown>) => void;

export const MessageSchema = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(200), z.int()]).optional(),
  method: z.string().min(1).max(100),
  params: z.record(z.string(), z.unknown()).optional(),
});
/** What a program sends back after we asked it something, in the older revisions. */
export const ReplySchema = z.union([
  z.strictObject({ jsonrpc: z.literal('2.0'), id: z.string().max(200), result: z.unknown() }),
  z.strictObject({ jsonrpc: z.literal('2.0'), id: z.string().max(200), error: z.unknown() }),
]);
export const MetaSchema = z.object({
  'io.modelcontextprotocol/protocolVersion': z.string().max(40),
  'io.modelcontextprotocol/clientCapabilities': z.record(z.string(), z.unknown()),
});
export const TokenSchema = z.object({ progressToken: z.union([z.string().max(200), z.int()]) });
export const CallSchema = z.object({
  name: z.string().max(128),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}
