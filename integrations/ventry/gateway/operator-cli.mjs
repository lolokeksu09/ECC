import { fetchOperatorStatus } from './operator-status.mjs';

try {
  const value = await fetchOperatorStatus({
    resource: process.env.VENTRY_MCP_RESOURCE,
    token: process.env.VENTRY_OPERATOR_ACCESS_TOKEN,
  });
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
} catch {
  // Do not emit exceptions, credentials, response bodies or configured endpoints.
  process.stderr.write('Operator status unavailable; check the authorized HTTPS resource, route and access scope.\n');
  process.exitCode = 1;
}
