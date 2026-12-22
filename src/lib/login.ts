const LOGIN_PAGE_URL = import.meta.env.DEV
  ? "http://localhost:4321/login"
  : "https://login.ebichu.cc/login";

export function buildLoginHref(returnTo?: string): string {
  if (!returnTo) return LOGIN_PAGE_URL;
  const separator = LOGIN_PAGE_URL.includes("?") ? "&" : "?";
  return `${LOGIN_PAGE_URL}${separator}return_to=${encodeURIComponent(returnTo)}`;
}
