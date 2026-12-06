/**
 * Regression test for the CP10.9 production defect.
 *
 * The health probe used `occurredAt: new Date().toISOString()`. The hub
 * identifies an event by `eventId` + the hash of the RAW payload, so a
 * probe whose payload changed on every call answered `409
 * EVENT_ID_CONFLICT` from the second call onwards - and BeerPOS treated
 * 409 as "cannot reach BeerZaloHub". The "check connection" button in the
 * UI therefore always failed on a perfectly healthy system.
 */
process.env.NODE_ENV = 'test';

const BeerZaloHubClient = require('../../src/services/notify/provider/BeerZaloHubClient');

describe('BeerZaloHubClient.health - the probe must be deterministic', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /**
   * Captures the raw body of every request, and answers with a status.
   */
  function captureFetch(status) {
    const bodies = [];
    globalThis.fetch = jest.fn(async (_url, options) => {
      bodies.push(options.body.toString('utf8'));
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: new Map(),
        text: async () => JSON.stringify({ error: 'PROBE' }),
        json: async () => ({ error: 'PROBE' })
      };
    });
    return bodies;
  }

  beforeEach(() => {
    process.env.BEERZALOHUB_URL = 'http://hub.test';
    process.env.BEERZALOHUB_INTEGRATION_SECRET = 'a'.repeat(64);
  });

  test('the probe body is byte-identical across calls', async () => {
    const bodies = captureFetch(409);

    await BeerZaloHubClient.health();
    await BeerZaloHubClient.health();

    expect(bodies.length).toBe(2);
    expect(bodies[0]).toBe(bodies[1]);
  });

  test('409 EVENT_ID_CONFLICT counts as "the hub is alive"', async () => {
    captureFetch(409);

    const result = await BeerZaloHubClient.health();

    expect(result.success).toBe(true);
    expect(result.status).toBe(409);
    expect(result.error).toBeNull();
  });

  test('400 and 422 still count as "the hub is alive"', async () => {
    captureFetch(400);
    expect((await BeerZaloHubClient.health()).success).toBe(true);

    captureFetch(422);
    expect((await BeerZaloHubClient.health()).success).toBe(true);
  });

  test('401 still counts as "cannot reach the hub"', async () => {
    captureFetch(401);

    const result = await BeerZaloHubClient.health();

    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
  });
});
