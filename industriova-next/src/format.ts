const currency = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 2, minimumFractionDigits: 0,
});
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const money = (value: number) => currency.format(value);
export const count = (value: number) => number.format(value);
export const integer = (value: number) => whole.format(value);
export const compareNames = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export function unitPrice(amount: number) {
  const scaled = amount * 100;
  const rounded = Math.round(scaled);
  const tolerance = Math.max(1, Math.abs(scaled)) * Number.EPSILON * 2;
  return "$" + cents.format((Math.abs(scaled - rounded) <= tolerance ? rounded : Math.ceil(scaled)) / 100);
}
export const pct = (ratio: number) => Math.max(0, Math.min(100, (ratio || 0) * 100));
export const title = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
export const asset = (path: string) => "/assets/" + path;
export const elapsed = (value: number) => {
  const seconds = Math.ceil(Math.max(value, 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours ? hours + "h " + minutes + "m" : minutes + "m " + String(seconds % 60).padStart(2, "0") + "s";
};
