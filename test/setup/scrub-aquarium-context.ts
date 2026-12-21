// Hermeticity (CTX-008): an agent harness running tests may export
// AQUARIUM_CONTEXT; scrub it at test-worker initialization so unrelated unit
// and contract suites never inherit ambient correlation references.
delete process.env.AQUARIUM_CONTEXT;
