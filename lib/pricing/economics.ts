/** Round up only when necessary, avoiding a floating-point extra cent at exact cents. */
export function ceilMoney(value: number): number {
  return Math.ceil(value * 100 - 1e-8) / 100;
}
export function netOf(price: number, taxRate: number, feeRate: number, fixedFee: number): number {
  return price / (1 + taxRate) - price * feeRate - fixedFee;
}
export function grossFor(net: number, taxRate: number, feeRate: number, fixedFee: number): number {
  return (net + fixedFee) / (1 / (1 + taxRate) - feeRate);
}
export function margin(price: number, cost: number, tax: number, fee: number, fixed: number): number | null {
  const net = netOf(price, tax, fee, fixed);
  return net > 0 ? (net - cost) / net : null;
}
