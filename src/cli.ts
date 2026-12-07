/**
 * The command line of the devtools, as a function: `main(argv, env, io)` returns the exit code, so it is tested
 * without starting a process. The `exponential-devtools` bin passes Node's process, files and stdin.
 *
 *   exponential-devtools ping https://www.example.com
 *   exponential-devtools query https://www.example.com --query '{ node(urlAlias: "") { name } }'
 *
 * A key is read only from --key-file or EXPONENTIAL_API_KEY, never from an argument (arguments end up in the shell
 * history and in the process list). Addresses must be https, except localhost.
 */

import { parseArgs } from 'node:util';
import {
  ExponentialError,
  apiKey,
  createClient,
  verifyWebhook,
  type AuthStrategy,
  type ClientResult,
  type ExponentialClient,
  type FetchLike,
} from '@exponentialcms/client';

/**
 * What the command line needs of the world: output, stdin, files and the network. Tests pass their own; the
 * `exponential-devtools` bin passes Node's process, files and stdin.
 *
 * @example
 * ```ts
 * import { main, type CliIo } from '@exponentialcms/devtools/cli';
 *
 * const out: string[] = [];
 * const io: CliIo = {
 *   stdout: (text) => out.push(text),
 *   stderr: (text) => out.push(text),
 *   readStdin: async () => new Uint8Array(),
 *   readFile: async () => '',
 * };
 * const code = await main(['--help'], {}, io);
 * ```
 */
export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
  /** The whole of stdin, as bytes (verify-webhook reads the raw body). */
  readStdin(): Promise<Uint8Array>;
  readFile(path: string): Promise<string>;
  fetch?: FetchLike;
  /** Whether stdin is a terminal (nothing piped in): verify-webhook then refuses to wait for a body. */
  stdinIsTTY?: boolean;
  /**
   * The permission bits of a file (stat mode), to warn about a key or secret file others can read; undefined where
   * they mean nothing (Windows).
   */
  fileMode?(path: string): Promise<number | undefined>;
  /** Ctrl+C: aborts a running request or the event feed (exit code 130). */
  signal?: AbortSignal;
  /** Now in milliseconds (timing, webhook timestamps). */
  now?(): number;
}

/**
 * The help text of the command line (`exponential-devtools --help`): commands, options and exit codes.
 *
 * @example
 * ```ts
 * import { USAGE } from '@exponentialcms/devtools/cli';
 *
 * console.log(USAGE);
 * ```
 */
export const USAGE = `Usage: exponential-devtools <command> [options]

Commands:
  ping <url>                     siteaccess, languages, schema hash and timing of a site
  query <url> --query <doc>      runs a query (or --file <doc.graphql>); prints data, cache tags, cache state, rate limit
  tags <url> <urlAlias>          the cache tags of a node page ("" is the root)
  events <url>                   follows the event feed (/api/graphql/subscribe), resumes with Last-Event-ID
  verify-webhook --secret-file <f> --timestamp <t> --signature <s> < body
                                 checks a captured webhook delivery

Options:
  --siteaccess <name>            the siteaccess (header X-Siteaccess)
  --key-file <file>              a file holding an API key (or the environment variable EXPONENTIAL_API_KEY)
  --variables <json>             query: the variables as a JSON object
  --operation-name <name>        query: the operation to run
  --language <code>              tags: the language of the node (eng-GB)
  --last-event-id <id>           events: resume after this event
  --max-events <n>               events: stop after n events
  --tolerance <seconds>          verify-webhook: how old the timestamp may be (default 300; a capture may need more)
  --timeout <ms>                 per request (default 30000)
  --json                         JSON output
  --help

A key is never an argument: use --key-file or EXPONENTIAL_API_KEY. Addresses must be https, except localhost,
127.0.0.0/8 and [::1]. Exit codes: 0 done, 1 the site said no, 2 a usage error, 130 stopped with Ctrl+C.`;

/**
 * The subscription `events` runs unless --query or --file gives another.
 *
 * @example
 * ```ts
 * import { EVENTS_DOCUMENT } from '@exponentialcms/devtools/cli';
 *
 * console.log(EVENTS_DOCUMENT.startsWith('subscription')); // true
 * ```
 */
export const EVENTS_DOCUMENT = `subscription ExponentialDevtoolsEvents {
  contentEvents { id event time objectId classIdentifier name language mainNodeId nodeIds parentNodeIds }
}`;

/**
 * The query `ping` sends: the siteaccess, its languages and the schema hash.
 *
 * @example
 * ```ts
 * import { PING_DOCUMENT } from '@exponentialcms/devtools/cli';
 *
 * const result = await client.execute(PING_DOCUMENT);
 * ```
 */
export const PING_DOCUMENT = 'query ExponentialDevtoolsPing { siteaccess { name languages schemaHash } }';

/**
 * The query `tags` sends for a node page; the cache tags come from the answer's header, not from its data.
 *
 * @example
 * ```ts
 * import { TAGS_DOCUMENT } from '@exponentialcms/devtools/cli';
 *
 * const result = await client.execute(TAGS_DOCUMENT, { urlAlias: 'news', language: 'eng-GB' });
 * console.log(result.cacheTags);
 * ```
 */
export const TAGS_DOCUMENT = `query ExponentialDevtoolsTags($urlAlias: String, $language: String) {
  node(urlAlias: $urlAlias, language: $language) { id name url }
}`;

class UsageError extends Error {}

/**
 * The exit code of a command stopped with Ctrl+C (128 + SIGINT), as shells expect.
 *
 * @example
 * ```ts
 * import { EXIT_INTERRUPTED, main } from '@exponentialcms/devtools/cli';
 *
 * const controller = new AbortController();
 * const running = main(['events', 'https://www.example.com'], process.env, { ...io, signal: controller.signal });
 * controller.abort();
 * if ((await running) === EXIT_INTERRUPTED) console.log('stopped');
 * ```
 */
export const EXIT_INTERRUPTED = 130;

/** How many arguments each command takes after its name. */
const POSITIONALS: Record<string, number> = { ping: 1, query: 1, tags: 2, events: 1, 'verify-webhook': 0 };

/** Reads a key or secret file (trimmed) and warns when its group or others may read it. */
async function readSecretFile(io: CliIo, path: string): Promise<string> {
  const mode = io.fileMode ? await io.fileMode(path).catch(() => undefined) : undefined;
  if (mode !== undefined && (mode & 0o077) !== 0) {
    io.stderr(`exponential-devtools: warning: ${path} can be read by other users (mode ${(mode & 0o777).toString(8)}); chmod 600 it\n`);
  }
  return (await io.readFile(path)).trim();
}

const SECRET_FLAGS = /^--?(key|api-key|apikey|token|secret|password|bearer)(=|$)/i;

/**
 * Checks an address: https, or http on localhost; no user name or password in it. Returns it normalized.
 *
 * @example
 * ```ts
 * import { checkUrl } from '@exponentialcms/devtools/cli';
 *
 * checkUrl('https://www.example.com/'); // 'https://www.example.com'
 * checkUrl('http://localhost:8080'); // 'http://localhost:8080'
 * // checkUrl('http://www.example.com') throws: only localhost may use http
 * ```
 */
export function checkUrl(text: string | undefined): string {
  if (!text) {
    throw new UsageError('the address of the site is missing');
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new UsageError(`not an address: ${text}`);
  }
  if (url.username || url.password) {
    throw new UsageError('an address must not carry a user name or password');
  }
  // the URL parser has normalized the host already (127.1 becomes 127.0.0.1, [::0:1] becomes [::1])
  const host = url.hostname;
  const local = host === 'localhost' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new UsageError(`${url.protocol}//${url.host} is not https: only localhost, 127.0.0.0/8 and [::1] may use http`);
  }
  return url.toString().replace(/\/+$/, '');
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function rateText(rate: ClientResult<unknown>['rateLimit']): string {
  if (rate.limit === undefined && rate.remaining === undefined) {
    return '-';
  }
  return `${rate.remaining ?? '?'} of ${rate.limit ?? '?'} left${rate.resetSeconds !== undefined ? `, reset in ${rate.resetSeconds} s` : ''}`;
}

/**
 * Runs the command line and returns the exit code: 0 done, 1 the site said no (errors, a bad signature), 2 a usage
 * error.
 *
 * @example
 * ```ts
 * import { main } from '@exponentialcms/devtools/cli';
 *
 * const code = await main(['ping', 'https://www.example.com', '--json'], process.env, io);
 * process.exitCode = code;
 * ```
 */
export async function main(argv: string[], env: Record<string, string | undefined>, io: CliIo): Promise<number> {
  const now = io.now ?? Date.now;
  try {
    if (argv.some((a) => /expk_/i.test(a))) {
      // never echo the value: it is a key, and this message may end up in a log
      throw new UsageError('an argument holds an API key (expk_...): keys on the command line end up in the shell history and the process list; use --key-file or EXPONENTIAL_API_KEY');
    }
    const secretFlag = argv.find((a) => SECRET_FLAGS.test(a));
    if (secretFlag) {
      throw new UsageError(
        `${secretFlag.split('=')[0] ?? secretFlag} is not accepted: a key or secret on the command line ends up in the shell history and the process list; use --key-file, --secret-file or EXPONENTIAL_API_KEY`,
      );
    }
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        siteaccess: { type: 'string' },
        'key-file': { type: 'string' },
        query: { type: 'string' },
        file: { type: 'string' },
        variables: { type: 'string' },
        'operation-name': { type: 'string' },
        language: { type: 'string' },
        'last-event-id': { type: 'string' },
        'max-events': { type: 'string' },
        'secret-file': { type: 'string' },
        timestamp: { type: 'string' },
        signature: { type: 'string' },
        tolerance: { type: 'string' },
        timeout: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    });
    const [command, ...rest] = positionals;
    if (values.help || !command) {
      io.stdout(`${USAGE}\n`);
      return values.help ? 0 : 2;
    }
    const expected = Object.hasOwn(POSITIONALS, command) ? POSITIONALS[command] : undefined;
    if (expected === undefined) {
      throw new UsageError(`unknown command: ${command}`);
    }
    if (rest.length > expected) {
      throw new UsageError(`${command} takes ${expected === 0 ? 'no' : expected} argument${expected === 1 ? '' : 's'}; ${rest.length} given (quote a value with spaces)`);
    }
    const asJson = values.json === true;
    const out = (human: string, machine: unknown): void => io.stdout(`${asJson ? JSON.stringify(machine) : human}\n`);

    if (command === 'verify-webhook') {
      if (!values['secret-file']) {
        throw new UsageError('verify-webhook needs --secret-file');
      }
      if (io.stdinIsTTY) {
        throw new UsageError('verify-webhook reads the body from stdin: redirect or pipe the captured body (< delivery.json)');
      }
      const secret = await readSecretFile(io, values['secret-file']);
      const body = await io.readStdin();
      const tolerance = values.tolerance === undefined ? 300 : Number(values.tolerance);
      if (!Number.isFinite(tolerance) || tolerance < 0) {
        throw new UsageError('--tolerance takes a number of seconds');
      }
      const result = await verifyWebhook({ secret, timestamp: values.timestamp, signature: values.signature, body, toleranceSeconds: tolerance, now: now() });
      if (result.ok) {
        out(`valid: the signature matches the body (${body.length} bytes)`, { ok: true, bytes: body.length });
        return 0;
      }
      const hints: Record<string, string> = {
        missing: 'the secret, --timestamp or --signature is missing',
        stale_timestamp: 'the timestamp is too old (or not a number): a captured delivery needs a larger --tolerance',
        bad_signature: 'the signature does not match: check the secret, and that the body is the exact bytes received',
      };
      out(`invalid: ${result.reason}: ${hints[result.reason] ?? ''}`, { ok: false, reason: result.reason });
      return 1;
    }

    const url = checkUrl(rest[0]);
    const timeoutMs = values.timeout === undefined ? undefined : Number(values.timeout);
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 0)) {
      throw new UsageError('--timeout takes milliseconds');
    }
    let auth: AuthStrategy | undefined;
    const keyText = values['key-file'] ? await readSecretFile(io, values['key-file']) : env['EXPONENTIAL_API_KEY']?.trim();
    if (keyText) {
      try {
        auth = apiKey(keyText);
      } catch {
        throw new UsageError(`the key ${values['key-file'] ? `in ${values['key-file']}` : 'in EXPONENTIAL_API_KEY'} is not an Exponential API key (expk_...)`);
      }
    }
    const client: ExponentialClient = createClient({
      url,
      ...(values.siteaccess ? { siteaccess: values.siteaccess } : {}),
      ...(auth ? { auth } : {}),
      ...(io.fetch ? { fetch: io.fetch } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
    // Ctrl+C aborts a running request too, not only the event feed
    const requestOptions = io.signal ? { signal: io.signal } : {};

    if (command === 'ping') {
      const started = now();
      const result = await client.execute<{ siteaccess: { name: string; languages: string[]; schemaHash: string } | null }>(PING_DOCUMENT, undefined, requestOptions);
      const ms = now() - started;
      const site = result.data.siteaccess;
      const schemaHash = result.schemaHash ?? site?.schemaHash;
      const machine = {
        url: client.endpoint,
        siteaccess: site?.name ?? null,
        languages: site?.languages ?? [],
        schemaHash: schemaHash ?? null,
        status: result.status,
        durationMs: ms,
        requestId: result.requestId ?? null,
        rateLimit: result.rateLimit,
        signedIn: auth !== undefined,
      };
      const lines = [
        `${client.endpoint}: ${result.status} in ${ms} ms`,
        `siteaccess  ${site?.name ?? '-'}`,
        `languages   ${(site?.languages ?? []).join(', ') || '-'}`,
        `schema      ${schemaHash ?? '-'}`,
        `request id  ${result.requestId ?? '-'}`,
        `rate limit  ${rateText(result.rateLimit)}`,
        `signed in   ${auth ? 'yes (API key)' : 'no (anonymous)'}`,
      ];
      if (site?.schemaHash && result.schemaHash && site.schemaHash !== result.schemaHash) {
        lines.push(`warning: the header says schema ${result.schemaHash}, the answer ${site.schemaHash}`);
      }
      out(lines.join('\n'), machine);
      return 0;
    }

    if (command === 'query') {
      if (values.query !== undefined && values.file !== undefined) {
        throw new UsageError('query takes --query or --file, not both');
      }
      const document = values.query ?? (values.file !== undefined ? await io.readFile(values.file) : undefined);
      if (!document || document.trim() === '') {
        throw new UsageError('query needs --query <document> or --file <file>');
      }
      let variables: Record<string, unknown> | undefined;
      if (values.variables !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(values.variables);
        } catch {
          throw new UsageError('--variables is not JSON');
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new UsageError('--variables must be a JSON object');
        }
        variables = parsed as Record<string, unknown>;
      }
      const started = now();
      const result = await client.execute(document, variables, {
        ...requestOptions,
        allowPartial: true,
        ...(values['operation-name'] ? { operationName: values['operation-name'] } : {}),
      });
      const ms = now() - started;
      const codes = (result.errors ?? []).map((e) => e.extensions?.code ?? 'UNKNOWN');
      const machine = {
        data: result.data,
        errors: result.errors ?? null,
        cacheTags: result.cacheTags,
        cacheState: result.cacheState ?? null,
        rateLimit: result.rateLimit,
        schemaHash: result.schemaHash ?? null,
        requestId: result.requestId ?? null,
        status: result.status,
        durationMs: ms,
      };
      const lines = [
        json(result.data),
        '',
        `status      ${result.status} in ${ms} ms`,
        `cache tags  ${result.cacheTags.join(' ') || '-'}`,
        `cache       ${result.cacheState ?? '-'}`,
        `rate limit  ${rateText(result.rateLimit)}`,
        `schema      ${result.schemaHash ?? '-'}`,
        `request id  ${result.requestId ?? '-'}`,
      ];
      if (result.errors) {
        lines.push(...result.errors.map((e, i) => `error       ${codes[i] ?? 'UNKNOWN'}: ${e.message}`));
      }
      out(lines.join('\n'), machine);
      return result.errors ? 1 : 0;
    }

    if (command === 'tags') {
      const urlAlias = rest[1];
      if (urlAlias === undefined) {
        throw new UsageError('tags needs the url alias of a node (use "" for the root)');
      }
      const alias = urlAlias.replace(/^\/+|\/+$/g, '');
      const result = await client.execute<{ node: { id: number; name: string; url: string | null } | null }>(TAGS_DOCUMENT, {
        urlAlias: alias,
        ...(values.language ? { language: values.language } : {}),
      }, requestOptions);
      const node = result.data.node;
      if (!node) {
        out(`no node at "${alias}"`, { node: null, cacheTags: result.cacheTags });
        return 1;
      }
      out(
        [`${node.name} (node ${node.id}${node.url ? `, ${node.url}` : ''})`, ...result.cacheTags].join('\n'),
        { node, cacheTags: result.cacheTags, cacheState: result.cacheState ?? null, requestId: result.requestId ?? null },
      );
      return 0;
    }

    if (command === 'events') {
      if (values.query !== undefined && values.file !== undefined) {
        throw new UsageError('events takes --query or --file, not both');
      }
      const document = values.query ?? (values.file !== undefined ? await io.readFile(values.file) : EVENTS_DOCUMENT);
      const max = values['max-events'] === undefined ? undefined : Number(values['max-events']);
      if (max !== undefined && (!Number.isInteger(max) || max < 1)) {
        throw new UsageError('--max-events takes a positive number');
      }
      let lastId = values['last-event-id'];
      let count = 0;
      if (!asJson) {
        io.stderr(`following ${client.endpoint}/subscribe${lastId ? ` after ${lastId}` : ''} (Ctrl+C stops)\n`);
      }
      try {
        for await (const event of client.subscribe(document, undefined, {
          ...(lastId ? { lastEventId: lastId } : {}),
          ...(io.signal ? { signal: io.signal } : {}),
        })) {
          count++;
          if (event.id) {
            lastId = event.id;
          }
          out(`${event.id ?? '-'}  ${JSON.stringify(event.data)}`, { id: event.id ?? null, data: event.data });
          if (max !== undefined && count >= max) {
            break;
          }
        }
      } finally {
        if (lastId && !asJson) {
          io.stderr(`resume with --last-event-id ${lastId}\n`);
        }
      }
      return io.signal?.aborted ? EXIT_INTERRUPTED : 0;
    }

    throw new UsageError(`unknown command: ${command}`);
  } catch (error) {
    if (error instanceof UsageError || (error instanceof TypeError && 'code' in error && String((error as { code: unknown }).code).startsWith('ERR_PARSE_ARGS'))) {
      io.stderr(`exponential-devtools: ${error.message}\nRun exponential-devtools --help for the commands.\n`);
      return 2;
    }
    if (error instanceof ExponentialError && error.kind === 'aborted') {
      io.stderr('exponential-devtools: stopped\n');
      return EXIT_INTERRUPTED;
    }
    if (error instanceof ExponentialError) {
      const codes = (error as { codes?: unknown }).codes;
      const parts = [`exponential-devtools: ${error.kind}: ${error.message}`];
      if (Array.isArray(codes) && codes.length > 0) {
        parts.push(`codes: ${codes.join(', ')}`);
      }
      if (error.requestId) {
        parts.push(`request id: ${error.requestId}`);
      }
      if (error.kind === 'shield-challenge') {
        parts.push('the request shield wants a browser check: use a key (--key-file) or an exempt path');
      }
      io.stderr(`${parts.join('\n')}\n`);
      return 1;
    }
    io.stderr(`exponential-devtools: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
