/** Chip amounts as the solvers label them: up to 2 decimals, trailing zeros dropped. */
export function fmt(x: number): string {
  return x.toFixed(2).replace(/\.?0+$/, "");
}
