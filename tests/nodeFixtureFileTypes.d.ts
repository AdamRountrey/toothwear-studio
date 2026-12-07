/** Minimal Node-only fixture API; do not expose Node ambient globals to the browser app. */
declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string): Uint8Array;
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function mkdtempSync(prefix:string):string;
  export function writeFileSync(path:string,data:string|Uint8Array):void;
  export function rmSync(path:string,options:{recursive?:boolean;force?:boolean}):void;
}
declare module "node:child_process" {
  export function execFileSync(file:string,args:readonly string[],options:{stdio:"pipe"}):Uint8Array;
}
declare module "node:os" { export function tmpdir():string; }
declare module "node:path" {
  export function join(...paths:string[]):string;
  export function resolve(...paths:string[]):string;
  export const sep:string;
}
declare module "node:process" { export const env:Record<string,string|undefined>; }
