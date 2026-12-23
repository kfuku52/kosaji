// The single Node API used by the checked bridge protocol boundary.
declare module "node:crypto" {
  export function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean;
}
