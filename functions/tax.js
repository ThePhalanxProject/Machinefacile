const footer = "TVA non applicable, article L. 223-3 du code des impositions sur les biens et services (CIBS).";

function taxOptions(config) {
  if (config.mode === "test") return { automatic_tax: { enabled: true }, customer: {} };
  if (config.mode !== "live" || config.tax !== "franchise-FR" || !config.account)
    throw Error("Confirm the live merchant and VAT regime before deployment.");
  return {
    automatic_tax: { enabled: false },
    customer: { invoice_settings: { footer } },
  };
}

module.exports = { taxOptions };
