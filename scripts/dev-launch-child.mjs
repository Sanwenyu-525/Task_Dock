// 仅由 dev-launch.mjs 通过共享构建入口（物理内存准入）后调用；在准入后重新执行实例与端口预检。
import { launchTauri } from "./dev-launch.mjs";

void launchTauri(process.argv.slice(2), { alreadyGuarded: true });
