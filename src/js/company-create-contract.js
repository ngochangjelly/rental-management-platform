/** Entry point for the public /company-create-contract page. */
import { CompanyContractCreator } from "./components/company-contract-creator.js";

document.addEventListener("DOMContentLoaded", () => {
  window.publicContractCreator = new CompanyContractCreator();
});
