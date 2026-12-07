// Ambient names the documentation's code blocks may use without setting them up first (scripts/check-doc-blocks.mjs
// type-checks every block with this file). Each stands for something your own application has.
import type { ExponentialClient } from '@exponentialcms/client';
import type { DevtoolsMiddleware } from '@exponentialcms/devtools';
import type { CliIo } from '@exponentialcms/devtools/cli';

declare global {
  /** A client of your site, as `createClient({ url, siteaccess })` makes it. */
  const client: ExponentialClient;
  /** The address of your site, `https://www.example.com`. */
  const url: string;
  /** The devtools middleware of your client, as `devtoolsMiddleware()` makes it. */
  const devtools: DevtoolsMiddleware;
  /** Output, stdin, files and the network for the command line, as a test or the bin passes them. */
  const io: CliIo;
}

export {};
