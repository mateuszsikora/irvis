import { vi } from 'vitest';

/**
 * Enough of a WebGL 2 context for `SharpRenderer` to run in jsdom: every call
 * succeeds and draws nothing. What the shader draws: `test/gpu/`.
 */
export function fakeWebGl(overrides: Record<string, unknown> = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  const loseContext = vi.fn();
  const known: Record<string, unknown> = {
    getExtension: () => ({ loseContext }),
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    getShaderInfoLog: () => '',
    isContextLost: () => false,
    getError: () => 'NO_ERROR',
    getUniformLocation: (_program: unknown, name: string) => name,
    ...overrides,
  };
  const context = new Proxy(
    {},
    {
      get: (_target, name: string) => {
        if (/^[A-Z0-9_]+$/.test(name)) return name;
        return (...args: unknown[]) => {
          calls.push({ name, args });
          const own = known[name] as ((...a: unknown[]) => unknown) | undefined;
          return own ? own(...args) : name.startsWith('create') ? { name } : undefined;
        };
      },
    },
  );
  return {
    context: context as WebGL2RenderingContext,
    loseContext,
    count: (name: string) => calls.filter((c) => c.name === name).length,
    last: (name: string) => calls.filter((c) => c.name === name).at(-1)?.args,
    uniform: (name: string) =>
      calls
        .filter((c) => c.name.startsWith('uniform') && c.args[0] === name)
        .at(-1)
        ?.args.slice(1),
  };
}
export type FakeWebGl = ReturnType<typeof fakeWebGl>;

/** A canvas 2D context that draws nothing; the overlay and the picture need one. */
export const fake2d = () =>
  new Proxy(
    {},
    {
      get: (_target, name) => (name === 'measureText' ? () => ({ width: 10 }) : () => undefined),
      set: () => true,
    },
  ) as CanvasRenderingContext2D;
