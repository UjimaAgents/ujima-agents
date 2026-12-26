export const jsonRequest = (method: string, body?: object): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: body && JSON.stringify(body),
});
