export default { async rewrites() { return [{ source: '/triage-api/:path*', destination: 'http://127.0.0.1:4018/:path*' }]; } };
