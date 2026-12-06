// 仅由 dev-launch.mjs 获得共享构建名额后调用；在锁内重新执行实例与端口预检。
import { launchTauri } from "./dev-launch.mjs";

void launchTauri(process.argv.slice(2), { buildSlotAcquired: true });
