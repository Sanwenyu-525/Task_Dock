import { registerRootComponent } from "expo";

import App from "./App";
import { registerBackgroundPullTask } from "./src/lib/sync/backgroundTask";

// 后台仅拉取（P1-③）：任务定义必须在根组件注册前完成；默认关闭，按持久化开关恢复注册。
registerBackgroundPullTask();
registerRootComponent(App);
