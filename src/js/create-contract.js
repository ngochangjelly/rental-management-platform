/** Entry point for the public /create-contract page. */
import { PublicContractCreator } from "./components/public-contract-creator.js";

document.addEventListener("DOMContentLoaded", () => {
  window.publicContractCreator = new PublicContractCreator();
});
