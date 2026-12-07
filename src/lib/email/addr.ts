export const normaliseAddress = (e: string) => e.trim().toLowerCase().slice(0, 254);
const ADDRESS = /^[^\s@<>",;]{1,64}@[^\s@<>",;]{1,255}\.[^\s@<>",;]{2,}$/;
export const isValidAddress = (e: string) => ADDRESS.test(e.trim());

/** Header values must never carry line breaks (header injection). Display names are also stripped of quotes and angle brackets. */
export function cleanHeader(v: string): string {
  return v.replace(/[\r\n]+/g, " ").trim();
}
export function formatFrom(name: string, email: string): string {
  const n = cleanHeader(name).replace(/["<>\\]/g, "");
  return n ? `${n} <${email}>` : email;
}
