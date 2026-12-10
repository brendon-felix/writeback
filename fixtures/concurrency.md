# Concurrency and coordination

Concurrency is about structuring work so tasks can make progress independently. Parallelism is about work actually happening at the same time.

## A mental model

One cook can switch between dishes while they’re in the oven. Two cooks can chop at the same time. The first is concurrent; the second is also parallel.

Back to [[course|Systems Design]].

```rust
let jobs = ["measure", "compare", "write down the result"];
```
