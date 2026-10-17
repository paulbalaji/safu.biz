import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { ContactsProvider } from "./contacts-context.js";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("App root is missing");
createRoot(root).render(
  <ContactsProvider>
    <App />
  </ContactsProvider>,
);
