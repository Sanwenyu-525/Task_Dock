import { useState } from "react";
import FilesWorkspaceToolbar from "../../../files/FilesWorkspaceToolbar";
import "../../../files/files.css";

export default function FilesToolbarStyleSample() {
  const [source, setSource] = useState<"files" | "recycle">("files");
  const [scope, setScope] = useState<"project" | "global">("project");
  return (
    <div className="cl-style-stage cl-file-toolbar-sample">
      <div className="fw-root">
        <FilesWorkspaceToolbar source={source} onSource={setSource} project={{name:"示例项目"}}
          projectScoped={scope === "project"} onScope={setScope} />
      </div>
    </div>
  );
}

