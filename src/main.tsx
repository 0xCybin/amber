import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

import "@fontsource-variable/inter";
import "@fontsource/fraunces";
import "@fontsource/fraunces/600.css";
import "@fontsource/fraunces/700.css";
import "./styles/theme.css";
import "./App.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
