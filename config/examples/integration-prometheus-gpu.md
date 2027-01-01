# Example: a GPU server widget from Prometheus

Add a **Prometheus** integration under Settings > Monitoring, name it after the machine
(for example "GPU server"), and paste lines like these into **Metrics**. They assume
node_exporter and the NVIDIA DCGM exporter on the machine.

Each line is `key | label | unit | max | expression`.

```
gpu.util   | GPU             | %  | 100 | avg(DCGM_FI_DEV_GPU_UTIL)
gpu.memory | GPU memory      | %  | 100 | 100 * sum(DCGM_FI_DEV_FB_USED) / (sum(DCGM_FI_DEV_FB_USED) + sum(DCGM_FI_DEV_FB_FREE))
cpu        | CPU             | %  | 100 | 100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m])))
gpu.temp   | GPU temperature | °C | 100 | max(DCGM_FI_DEV_GPU_TEMP)
```

Press **Test** to see the figures before saving. Each Prometheus or JSON integration gets
its own widget in the infrastructure overview, titled with the name you gave it.
