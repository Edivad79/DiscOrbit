# DiscOrbit

Web app serverless ed event-driven su **Microsoft Azure** per catalogare, analizzare e confrontare collezioni di dischi in vinile e CD.
Progetto per il corso di **Cloud Computing A.A. 2026/27 - Universita degli Studi di Salerno**.

## Team e Divisione dei Ruoli
* **Giuseppe Rossano - Membro A:** Acquisizione dischi, API Management, Azure Functions in Python, Blob Storage, Event Grid, Queue Storage, Document Intelligence, AI Translator, Key Vault e Managed Identity.
* **Davide Valiante - Membro B:** Frontend React, Entra ID, Cosmos DB, Azure OpenAI, AI Search e report email settimanale con Communication Services.

## Architettura e Sicurezza
* **Region principale:** `germanywestcentral`
* **Zero secrets nel repository:** tutte le credenziali sono gestite tramite **Managed Identity**, **Azure Key Vault** e **Application Settings**.
