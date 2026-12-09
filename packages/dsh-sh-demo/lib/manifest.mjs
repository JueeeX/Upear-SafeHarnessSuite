/**
 * Package manifest for the demo fixture.
 *
 * Plain JS on purpose: the demo server must run under a bare `node`, with no
 * build step and no dependency, because it may be launched by the DSH host on a
 * machine where this repository is not installed.
 * @module
 */

/** The demo package manifest: private, dependency-free MCP fixture server. */
export const manifest = {
  name: '@upear/dsh-sh-demo',
  version: '1.0.0',
  description: 'Synthetic MCP tool server used to demo the dsh-safeharness guard surfaces.',
  type: 'module',
  main: './nodes.mjs',
  bin: { 'dsh-sh-demo': './nodes.mjs' },
  engines: { node: '>=24' },
  private: true,
  license: 'UNLICENSED',
  files: ['nodes.mjs', 'lib/'],
}
