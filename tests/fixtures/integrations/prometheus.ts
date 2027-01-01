// Synthetic fixtures for the Prometheus provider. Shapes follow the Prometheus HTTP API v1
// instant query (GET /api/v1/query), documented at
// https://prometheus.io/docs/prometheus/latest/querying/api/#instant-queries (Prometheus 2.x and 3.x).
// Hosts and values are invented.

export const vector = (value: string) => ({
  status: 'success',
  data: {
    resultType: 'vector',
    result: [{ metric: { instance: 'compute.home.example:9400' }, value: [1767225600.123, value] }],
  },
})

export const emptyVector = { status: 'success', data: { resultType: 'vector', result: [] } }

export const nanVector = vector('NaN')

export const badQuery = {
  status: 'error',
  errorType: 'bad_data',
  error: 'invalid parameter "query": 1:5: parse error: unexpected end of input',
}
