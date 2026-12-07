import React from "react";
import ReactDOM from "react-dom/client";
import { WearApp } from "./WearApp";
import "./wear.css";

const ContactCheck = React.lazy(() => import("./ContactCheck").then(module => ({ default: module.ContactCheck })));
const contactCheck = new URLSearchParams(location.search).get("view") === "contact-check";
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{contactCheck ? <React.Suspense fallback={<p>Loading contact check…</p>}><ContactCheck /></React.Suspense> : <WearApp />}</React.StrictMode>
);
