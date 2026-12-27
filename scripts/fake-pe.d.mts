export function fakeExe(version: string): Buffer
export function fakeDll(names: string[], data?: Buffer, text?: string): Buffer
export function f4seData(what?: { address?: number; structure?: number; versions?: string[] }): Buffer
export function fakePlugin(masters?: string[], flags?: number): Buffer
