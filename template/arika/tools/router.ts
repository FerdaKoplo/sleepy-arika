import type {
  FastifyReply,
  FastifyRequest,
  RouteGenericInterface,
  RouteShorthandOptions,
} from "fastify";

export interface ArikaContext {
  readonly departmentId: string;
  readonly workerCount: number;
  ownerOf(key: string): string;
}

export interface ArikaWhisper<
  T extends RouteGenericInterface = RouteGenericInterface,
> {
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  url: string;
  options?: RouteShorthandOptions;
  handler(
    request: FastifyRequest<T>,
    reply: FastifyReply,
    context: ArikaContext,
  ): Promise<unknown> | unknown;
}

export function defineWhisper<
  T extends RouteGenericInterface = RouteGenericInterface,
>(whisper: ArikaWhisper<T>): ArikaWhisper<T> {
  return whisper;
}
