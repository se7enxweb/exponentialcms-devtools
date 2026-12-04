/** Fakes shared by the tests: a fetch that answers from a list, and recorded calls. */
import type { FetchLike } from '@exponentialcms/client';

export interface FakeAnswer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Throw instead of answering (a network error). */
  fail?: Error;
  /** A text/event-stream body. */
  stream?: string[];
}

export interface Call {
  url: string;
  init: RequestInit;
}

export function fakeFetch(answers: FakeAnswer[]): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const answer = answers.shift();
    if (!answer) {
      throw new Error(`no answer left for ${url}`);
    }
    if (answer.fail) {
      throw answer.fail;
    }
    if (answer.stream) {
      const encoder = new TextEncoder();
      const parts = answer.stream;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of parts) {
            controller.enqueue(encoder.encode(part));
          }
          controller.close();
        },
      });
      return new Response(body, { status: answer.status ?? 200, headers: { 'Content-Type': 'text/event-stream', ...(answer.headers ?? {}) } });
    }
    const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body ?? { data: null });
    return new Response(text, { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json', ...(answer.headers ?? {}) } });
  };
  return { fetch, calls };
}

export function headersOf(call: Call | undefined): Record<string, string> {
  return (call?.init.headers ?? {}) as Record<string, string>;
}
