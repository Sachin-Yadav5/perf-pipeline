## Changes

<!-- Describe what changed -->

## Performance test (optional)

To run a performance test on this PR, add a `perf` block below (copy the example from the comment, outside the comment, and edit the values).
The test starts automatically when the block is present and the result is posted to Slack. List as many APIs as you want to test.
If you do not need a performance test, leave this section as it is.

<!--
```perf
- path: /api/products
  method: GET
  users: 50
  ramp_up: 10
  duration: 60
  think_time: 200
  max_avg_response_time: 300
  max_error_rate: 1
```

To run only JMeter or only Clinic.js, use the object form instead:

```perf
tests: jmeter        # jmeter, clinic or both (default: both)
apis:
  - path: /api/products
```
-->
