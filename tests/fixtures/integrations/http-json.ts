// Synthetic document for the generic JSON provider. It models no product: it is an invented
// status document with nested objects, arrays, text, booleans and a null.

export const statusDocument = {
  system: { cpu_percent: 12.5, name: 'printer.home.example', ready: true, fan: null },
  queues: [
    { name: 'main', waiting: 4 },
    { name: 'slow', waiting: 0 },
  ],
}
