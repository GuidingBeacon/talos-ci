import React from "react";
import { createRoot } from "react-dom/client";
import { DebugPage } from "./DebugPage.js";
import { installBrowserLogging } from "./browser-logging.js";
import "./styles.css";
import "./debug.css";

installBrowserLogging();
createRoot(document.getElementById("root")!).render(<React.StrictMode><DebugPage /></React.StrictMode>);
