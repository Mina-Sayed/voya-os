export function GET(): Response {
  // The homepage also handles auth callbacks; do not forward alias query parameters.
  return new Response(null, { status: 308, headers: { Location: "/" } });
}
