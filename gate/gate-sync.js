(() => {
  const CLIENT_ID = "542efdee-6f54-42b2-b687-ba1ca9fff9f1";
  const REDIRECT_URI = "https://stdiscorbita.z1.web.core.windows.net/";
  const PENDING_KEY = "discorbit_pending_action_v1";
  const LOGGED_OUT_KEY = "discorbit_logged_out_v1";

  const firstName = (acc) =>
    ((acc && (acc.name || acc.username)) || "").trim().split(/\s+/)[0] || "Utente";
  const initials = (name) => {
    const p = (name || "U").trim().split(/\s+/);
    return ((p[0] || "")[0] || "") + ((p[1] || "")[0] || "") || "U";
  };
  const findAuthBtn = () =>
    Array.from(document.querySelectorAll("button,a")).find(
      (el) => el.id !== "discorbit-logout-btn" && /Accedi con Microsoft|Ciao,|Profilo di /i.test(el.textContent || "")
    );
  const findRaccoltaNav = () =>
    Array.from(document.querySelectorAll("header button, nav button, header a, nav a")).find(
      (el) => /^La mia raccolta$/i.test((el.textContent || "").trim())
    );
  const isCollectionActive = () => {
    const nav = findRaccoltaNav();
    if (!nav) return false;
    const cls = nav.className || "";
    return /\bactive\b/.test(cls) || nav.getAttribute("aria-current") === "page" || nav.getAttribute("aria-selected") === "true";
  };

  const toast = (msg) => {
    let el = document.getElementById("discorbit-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "discorbit-toast";
      el.style.cssText =
        "position:fixed;right:16px;bottom:16px;z-index:99999;background:#0f172a;color:#f8fafc;border:1px solid #38bdf8;padding:10px 14px;border-radius:10px;font:500 13px/1.4 system-ui,sans-serif;box-shadow:0 10px 28px rgba(0,0,0,.45)";
      document.body.appendChild(el);
    }
    el.textContent = msg;
    clearTimeout(el._t);
    el._t = setTimeout(() => el.remove(), 3200);
  };

  let msalRef = null;
  let accRef = null;
  const resolveUserId = () => (accRef ? (accRef.username || accRef.localAccountId || accRef.homeAccountId || null) : null);
  const draftKey = () => "discorbit_draft_v2_" + (resolveUserId() || "anon");

  const loadDraft = () => {
    try {
      const raw = sessionStorage.getItem(draftKey());
      const parsed = raw ? JSON.parse(raw) : null;
      return { adds: Array.isArray(parsed?.adds) ? parsed.adds : [], deletes: Array.isArray(parsed?.deletes) ? parsed.deletes : [] };
    } catch { return { adds: [], deletes: [] }; }
  };
  let lastServerItems = [];
  let draftSyncObserver = null;

  const extractItemsFromPayload = (data) => {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.items)) return data.items;
    return [];
  };

  const applyDraftToHomeDom = () => {
      if (!isCollectionActive()) {
        document.getElementById("discorbit-draft-preview")?.remove();
        return;
      }
      const d = loadDraft();
      const delIds = new Set((d.deletes || []).map((x) => String(x.itemId || "")).filter(Boolean));
      try {
        (JSON.parse(sessionStorage.getItem("__discorbit_del_ids__") || "[]") || []).forEach((id) => delIds.add(String(id)));
      } catch {}
      let hiddenLabels = [];
      try {
        hiddenLabels = JSON.parse(sessionStorage.getItem("__discorbit_hidden_labels__") || "[]") || [];
        const map = JSON.parse(sessionStorage.getItem("__discorbit_del_map__") || "{}");
        for (const id of delIds) {
          if (map && map[id] && !hiddenLabels.includes(map[id])) hiddenLabels.push(map[id]);
        }
      } catch {}
      const hasDeletes = delIds.size > 0 || hiddenLabels.length > 0;
      const pendingDeleteCount = Math.max((d.deletes || []).length, delIds.size);

      const host = document.querySelector("main") || document.body;
      if (!host) return;

      host.querySelectorAll(".compare-diff-list li, li, tr, article, [data-item-id]").forEach((el) => {
        if (el.closest("#discorbit-profile-card") || el.closest("#discorbit-draft-preview")) return;
        const idAttr = el.getAttribute("data-item-id") || "";
        const delBtn = el.querySelector("[data-delete-id], button[data-id]");
        const btnId = delBtn ? (delBtn.getAttribute("data-delete-id") || delBtn.getAttribute("data-id") || "") : "";
        const matchId = idAttr || btnId;
        const normTxt = (el.textContent || "").replace(/rimuovi/gi, "").trim().toLowerCase();
        const matchLabel = hasDeletes && hiddenLabels.some((lbl) => lbl && normTxt.includes(lbl));

        if ((matchId && delIds.has(String(matchId))) || matchLabel) {
          el.dataset.discorbitHiddenDraft = "1";
          el.style.display = "none";
        } else if (el.dataset.discorbitHiddenDraft === "1") {
          delete el.dataset.discorbitHiddenDraft;
          el.style.display = "";
        }
      });

      if (delIds.size > 0) {
        const alreadyHidden = host.querySelectorAll('[data-discorbit-hidden-draft="1"]').length;
        const needed = Math.max(0, delIds.size - alreadyHidden);
        if (needed > 0) {
          let count = 0;
          const btns = Array.from(host.querySelectorAll("button"));
          for (const btn of btns) {
            if (count >= needed) break;
            if (btn.closest("#discorbit-profile-card") || btn.closest("#discorbit-draft-preview")) continue;
            if (!/(rimuovi|elimina|delete)/i.test((btn.textContent || "") + " " + (btn.getAttribute("aria-label") || ""))) continue;
            const row = btn.closest("li, tr, article");
            if (!row) continue;
            if (row.dataset.discorbitHiddenDraft === "1") continue;
            row.dataset.discorbitHiddenDraft = "1";
            row.style.display = "none";
            count++;
          }
        }
      }

      let box = document.getElementById("discorbit-draft-preview");
      if (!d.adds || !d.adds.length) {
        box?.remove();
        return;
      }
      if (!box) {
        box = document.createElement("section");
        box.id = "discorbit-draft-preview";
        box.style.cssText =
          "margin:0 auto 18px;max-width:1120px;padding:14px 18px;border-radius:14px;background:rgba(2,132,199,.12);border:1px dashed rgba(56,189,248,.65);color:#e2e8f0";
        const card = document.getElementById("discorbit-profile-card");
        if (card && card.parentElement) card.insertAdjacentElement("afterend", box);
        else host.prepend(box);
      }
      box.innerHTML =
        `<div style="font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#7dd3fc;margin-bottom:8px">Elementi in bozza (${d.adds.length})</div>` +
        `<ul style="list-style:none;padding:0;margin:0;display:grid;gap:6px">` +
        d.adds.map((a, idx) =>
          `<li style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:8px 12px;border-radius:10px;background:rgba(15,23,42,.75);border:1px solid rgba(148,163,184,.25)">` +
          `<span><strong>${(a.preview?.title || "Disco in bozza")}</strong> — ${(a.preview?.artist || "")} <em>(in bozza)</em></span>` +
          `<button type="button" data-remove-draft-idx="${idx}" style="padding:5px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.4);background:transparent;color:#e2e8f0;cursor:pointer">Rimuovi bozza</button>` +
          `</li>`
        ).join("") +
        `</ul>`;

      box.querySelectorAll("[data-remove-draft-idx]").forEach((btn) => {
        btn.onclick = () => {
          const idx = Number(btn.getAttribute("data-remove-draft-idx"));
          const cur = loadDraft();
          cur.adds.splice(idx, 1);
          saveDraft(cur);
          renderProfileCard();
          applyDraftToHomeDom();
      document.querySelectorAll("div.box-card").forEach((el) => {
        if (el.closest && el.closest("#discorbit-profile-card")) return;
        const t = (el.textContent || "").toLowerCase();
        if (/aggiunto .* alla (raccolta|wishlist)|rimosso .* dalla (raccolta|wishlist)/i.test(t)) {
          el.remove();
        }
      });
        };
      });
    };

const ensureRemoveClickHook = () => {
      if (window.__discorbitRemoveHookBound) return;
      window.__discorbitRemoveHookBound = true;
      const onRemoveEvt = (ev) => {
        (ev) => {
          const btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
          if (!btn || !/(rimuovi|elimina|delete)/i.test((btn.textContent || "") + " " + (btn.getAttribute("aria-label") || ""))) return;
          if (btn.closest("#discorbit-profile-card") || btn.closest("#discorbit-draft-preview")) return;
          const row = btn.closest("li, tr, article, div");
          const aria = btn.getAttribute("aria-label") || "";
          const raw = (aria || (row ? row.textContent : btn.parentElement?.textContent || "")) || "";
          const label = raw.replace(/(rimuovi|elimina|delete|da raccolta|da wishlist)/gi, "").trim().toLowerCase().slice(0, 80);
          if (label) {
            try { sessionStorage.setItem("__discorbit_last_del_label__", label); } catch {}
          }
          try {
            const cur = JSON.parse(sessionStorage.getItem("__discorbit_hidden_labels__") || "[]");
            if (!cur.includes(label)) {
              cur.push(label);
              sessionStorage.setItem("__discorbit_hidden_labels__", JSON.stringify(cur));
            }
          } catch {}
          const item = btn.closest(".compare-diff-item, li, tr, article");
          if (item && !item.closest("#discorbit-profile-card") && !item.closest("#discorbit-draft-preview")) {
            item.dataset.discorbitHiddenDraft = "1";
            item.style.display = "none";
          }
          setTimeout(() => applyDraftToHomeDom(), 0);
        },
        true
      };
      document.addEventListener("click", onRemoveEvt, true);
      document.addEventListener("pointerdown", onRemoveEvt, true);
    };

    const ensureDraftObserver = () => {
    if (draftSyncObserver || !document.body) return;
    draftSyncObserver = new MutationObserver(() => {
      if (window.__discorbitApplyingDraft) return;
      window.__discorbitApplyingDraft = true;
      try { applyDraftToHomeDom(); } finally { window.__discorbitApplyingDraft = false; }
    });
    draftSyncObserver.observe(document.body, { childList: true, subtree: true });
  };

  const saveDraft = (d) => {
    try { sessionStorage.setItem(draftKey(), JSON.stringify(d)); } catch {}
  };

  const normalizeApiUrl = (rawUrl) => {
    try {
      const u = new URL(rawUrl, window.location.origin);
      const uid = resolveUserId();
      if (uid && /\/api\//.test(u.pathname)) {
        const cur = u.searchParams.get("userId");
        if (!cur || /^ospite$/i.test(cur)) u.searchParams.set("userId", uid);
      }
      return u.toString();
    } catch { return rawUrl; }
  };

  const origFetch = window.fetch.bind(window);
  const lastGetUrls = new Set();
  let fetchInstalled = false;
  const installFetch = () => {
    if (fetchInstalled) return;
    fetchInstalled = true;
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      const method = ((init && init.method) || (typeof input === "object" && input && input.method) || "GET").toUpperCase();
      const isStaticOrAuth = /msal|login\.microsoftonline|esm\.sh|blob\.core\.windows\.net\/\$web|assets\//i.test(url);

      if (!isStaticOrAuth && /\/api\/.*items/i.test(url) && method === "GET") {
        lastGetUrls.add(normalizeApiUrl(url));
        const norm = normalizeApiUrl(url);
        const res = await origFetch(norm, init);
        const d = loadDraft();
        if (!res.ok || (!d.adds.length && !d.deletes.length)) return res;
        try {
          const data = await res.clone().json();
          const list = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : null);
          if (!list) return res;
          const delIds = new Set(d.deletes.map((x) => x.itemId).filter(Boolean));
          const filtered = list.filter((it) => !delIds.has(it?.id));
          const merged = filtered.concat(d.adds.map((x) => x.preview).filter(Boolean));
          const body = Array.isArray(data) ? merged : { ...data, items: merged };
          return new Response(JSON.stringify(body), { status: res.status, headers: { "Content-Type": "application/json" } });
        } catch { return res; }
      }

      if (accRef && !isStaticOrAuth && /\/api\/.*items/i.test(url) && ["POST", "DELETE", "PUT", "PATCH"].includes(method)) {
        const norm = normalizeApiUrl(url);
        const headers = {};
        if (init && init.headers) {
          if (init.headers instanceof Headers) init.headers.forEach((v, k) => (headers[k] = v));
          else if (Array.isArray(init.headers)) init.headers.forEach(([k, v]) => (headers[k] = v));
          else Object.assign(headers, init.headers);
        }
        const rawBody = init && init.body !== undefined ? init.body : null;
        let parsedBody = null;
        try { parsedBody = typeof rawBody === "string" ? JSON.parse(rawBody) : rawBody; } catch {}

        const d = loadDraft();
        if (method === "DELETE") {
          try {
            const m = norm.match(/\/items\/([^/?#]+)/i);
            if (m && m[1]) {
              const curIds = JSON.parse(sessionStorage.getItem("__discorbit_del_ids__") || "[]");
              const idVal = decodeURIComponent(m[1]);
              if (!curIds.includes(idVal)) {
                curIds.push(idVal);
                sessionStorage.setItem("__discorbit_del_ids__", JSON.stringify(curIds));
              try {
                const lbls = JSON.parse(sessionStorage.getItem("__discorbit_hidden_labels__") || "[]");
                const lastLbl = Array.isArray(lbls) && lbls.length ? lbls[lbls.length - 1] : "";
                if (lastLbl) {
                  const map = JSON.parse(sessionStorage.getItem("__discorbit_del_map__") || "{}");
                  map[idVal] = lastLbl;
                  sessionStorage.setItem("__discorbit_del_map__", JSON.stringify(map));
                }
              } catch {}
              }
            }
          } catch {}
          const m = norm.match(/\/items\/([^/?#]+)/i);
          const itemId = m ? decodeURIComponent(m[1]) : (parsedBody?.id || "");
          d.adds = d.adds.filter((x) => x.itemId !== itemId);
          if (!d.deletes.some((x) => x.itemId === itemId)) {
            d.deletes.push({ url: norm, method, headers, body: rawBody, itemId });
          }
          saveDraft(d);
          renderProfileCard();
          toast("Rimosso dalla bozza. Premi Salva modifiche per confermare.");
          return new Response(JSON.stringify({ draft: true, deleted: itemId }), { status: 202, headers: { "Content-Type": "application/json" } });
        }

        const uid = resolveUserId();
        const bodyObj = parsedBody && typeof parsedBody === "object" ? { ...parsedBody, userId: uid || parsedBody.userId } : parsedBody;
        const itemId = bodyObj?.id || ("draft-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6));
        const preview = {
          id: itemId,
          title: bodyObj?.title || bodyObj?.album || "Disco in bozza",
          artist: bodyObj?.artist || "",
          year: bodyObj?.year || "",
          listType: bodyObj?.listType || (/wishlist/i.test(norm) ? "wishlist" : "collection"),
          _draft: true,
        };
        d.deletes = d.deletes.filter((x) => x.itemId !== itemId);
        d.adds.push({ url: norm, method, headers, body: bodyObj ? JSON.stringify(bodyObj) : rawBody, itemId, preview });
        saveDraft(d);
        renderProfileCard();
        toast("Aggiunto alla bozza. Premi Salva modifiche per salvare sul DB.");
        return new Response(JSON.stringify({ draft: true, item: preview }), { status: 202, headers: { "Content-Type": "application/json" } });
      }

      return origFetch(input, init);
    };
  };

  const loginMicrosoft = (type = "login") => {
    try { sessionStorage.removeItem(LOGGED_OUT_KEY); } catch {}
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ type, ts: Date.now() }));
    msalRef?.loginRedirect({ scopes: ["openid", "profile", "email"], prompt: "select_account" });
  };

  const logoutToHome = async () => {
    try { sessionStorage.setItem(LOGGED_OUT_KEY, "1"); } catch {}
    try {
      sessionStorage.removeItem(PENDING_KEY);
      [localStorage, sessionStorage].forEach((st) =>
        Object.keys(st).forEach((k) => {
          if (/msal|login\.windows|542efdee-6f54-42b2-b687-ba1ca9fff9f1/i.test(k)) st.removeItem(k);
        })
      );
    } catch {}
    accRef = null;
    window.__discorbitAccount = null;
    try { await msalRef?.clearCache?.(); } catch {}
    window.location.replace(REDIRECT_URI);
  };

  const renderProfileCard = () => {
    const existing = document.getElementById("discorbit-profile-card");
    if (!isCollectionActive()) { existing && existing.remove(); return; }
    const host = document.querySelector("main") || document.body;
    if (!host) return;
    const card = existing || document.createElement("section");
    card.id = "discorbit-profile-card";
    card.style.cssText =
      "margin:14px auto 18px;max-width:1120px;padding:18px 20px;border-radius:16px;background:rgba(15,23,42,.94);border:1px solid rgba(125,211,252,.28);color:#e2e8f0;box-shadow:0 12px 32px rgba(0,0,0,.35)";

    if (!accRef) {
      card.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><div><div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#7dd3fc;font-weight:700">Profilo personale · Cloud Sync</div><h2 style="margin:4px 0;font-size:19px;color:#f8fafc">Accedi per sincronizzare raccolta e wishlist</h2></div><button id="dp-login-cta" type="button" style="padding:10px 16px;border-radius:10px;border:1px solid #38bdf8;background:#0284c7;color:#fff;font-weight:700;cursor:pointer">Accedi con Microsoft Entra ID</button></div>`;
      if (!existing) host.prepend(card);
      try { ensureRemoveClickHook(); } catch {}
      ensureDraftObserver();
      applyDraftToHomeDom();
      card.querySelector("#dp-login-cta").onclick = () => loginMicrosoft("profile");
      return;
    }

    const d = loadDraft();
    const total = d.adds.length + d.deletes.length;
    const fullName = accRef.name || accRef.username || firstName(accRef);
    card.innerHTML = `<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding-bottom:12px;border-bottom:1px solid rgba(148,163,184,.2)"><div style="display:flex;align-items:center;gap:12px"><div style="width:44px;height:44px;border-radius:12px;background:#0284c7;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:15px">${initials(fullName).toUpperCase()}</div><div><div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#7dd3fc;font-weight:700">Profilo personale · Cloud Sync</div><div style="font-size:18px;font-weight:800;color:#f8fafc">${fullName}</div><div style="font-size:12px;color:#94a3b8">${accRef.username || ""}</div></div></div><span style="padding:6px 11px;border-radius:999px;background:rgba(14,165,233,.16);border:1px solid rgba(56,189,248,.4);color:#bae6fd;font-size:12px;font-weight:600">Bozza: +${d.adds.length} / -${d.deletes.length}</span></div><div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding-top:12px"><div style="font-size:13px;color:#cbd5e1">Annulla toglie solo le selezioni in bozza; Salva scrive tutto sul tuo profilo.</div><div style="display:flex;gap:8px"><button id="dp-cancel" type="button" style="padding:8px 13px;border-radius:10px;border:1px solid rgba(148,163,184,.4);background:transparent;color:#e2e8f0;cursor:pointer;font-weight:600">Annulla modifiche</button><button id="dp-save" type="button" style="padding:8px 13px;border-radius:10px;border:1px solid #38bdf8;background:#0284c7;color:#fff;cursor:pointer;font-weight:700">Salva modifiche (${total})</button></div></div>`;
    if (!existing) host.prepend(card);

    card.querySelector("#dp-cancel").onclick = async () => {
      window.__discorbitCancellingDraft = true;
      const prevObserver = draftSyncObserver;
      try { draftSyncObserver?.disconnect(); } catch {}
      draftSyncObserver = null;
      try {
        try {
          sessionStorage.removeItem(draftKey());
          sessionStorage.removeItem("__discorbit_hidden_labels__");
          sessionStorage.removeItem("__discorbit_del_ids__");
          sessionStorage.removeItem("__discorbit_del_map__");
          sessionStorage.removeItem("__discorbit_last_del_label__");
        } catch {}
        saveDraft({ adds: [], deletes: [] });
        document.querySelectorAll('[data-discorbit-hidden-draft]').forEach((el) => {
          el.removeAttribute("data-discorbit-hidden-draft");
          el.style.removeProperty("display");
        });
        document.getElementById("discorbit-draft-preview")?.remove();
        renderProfileCard();
        applyDraftToHomeDom();
        toast("Bozza annullata.");
        try { window.dispatchEvent(new CustomEvent("discorbit:draft-cancel")); } catch {}
        for (const u of Array.from(lastGetUrls)) {
          if (!u || /\/lookup\b/i.test(u)) continue;
          try {
            const sep = u.includes("?") ? "&" : "?";
            const r = await origFetch(`${u}${sep}_cancel=${Date.now()}`, { cache: "no-store" });
            if (r && r.ok) {
              const ct = r.headers.get("content-type") || "";
              if (ct.includes("application/json")) {
                const payload = await r.clone().json().catch(() => null);
                try {
                  window.dispatchEvent(new CustomEvent("discorbit:draft-cancelled-data", { detail: { url: u, payload } }));
                } catch {}
              }
            }
          } catch {}
        }
        setTimeout(() => {
          document.querySelectorAll('[data-discorbit-hidden-draft]').forEach((el) => {
            el.removeAttribute("data-discorbit-hidden-draft");
            el.style.removeProperty("display");
          });
          document.getElementById("discorbit-draft-preview")?.remove();
          renderProfileCard();
          applyDraftToHomeDom();
          try { window.dispatchEvent(new CustomEvent("discorbit:sync-home")); } catch {}
          window.__discorbitCancellingDraft = false;
        }, 250);
      } finally {
        if (document.body && !draftSyncObserver) {
          draftSyncObserver = prevObserver || new MutationObserver(() => {
            if (window.__discorbitApplyingDraft || window.__discorbitCancellingDraft) return;
            window.__discorbitApplyingDraft = true;
            try { applyDraftToHomeDom(); } finally { window.__discorbitApplyingDraft = false; }
          });
          try { draftSyncObserver.observe(document.body, { childList: true, subtree: true }); } catch {}
        }
      }
    };
    card.querySelector("#dp-save").onclick = async () => {
      const cur = loadDraft();
      if (!cur.adds.length && !cur.deletes.length) { toast("Nessuna modifica in bozza."); return; }
      const saveBtn = card.querySelector("#dp-save");
      saveBtn.disabled = true;
      saveBtn.textContent = "Salvo...";
      try {
        for (const op of cur.adds) {
          const r = await origFetch(normalizeApiUrl(op.url), { method: op.method, headers: op.headers, body: op.body });
          if (!r.ok) throw new Error("Add HTTP " + r.status);
        }
        for (const op of cur.deletes) {
          const r = await origFetch(normalizeApiUrl(op.url), { method: op.method, headers: op.headers, body: op.body });
          if (!r.ok && r.status !== 404) throw new Error("Del HTTP " + r.status);
        }
        try { sessionStorage.removeItem("__discorbit_hidden_labels__"); sessionStorage.removeItem("__discorbit_del_ids__"); sessionStorage.removeItem("__discorbit_del_map__"); sessionStorage.removeItem("__discorbit_last_del_label__"); } catch {}
        saveDraft({ adds: [], deletes: [] });
        applyDraftToHomeDom();
          toast("Salvato sul database del tuo profilo.");
        findRaccoltaNav()?.click();
      } catch (err) {
        toast("Errore salvataggio: " + (err?.message || err));
      } finally {
        renderProfileCard();
      }
    };
  };

  const syncHeader = () => {
    const authBtn = findAuthBtn();
    if (authBtn) {
      if (!accRef) {
        authBtn.removeAttribute("disabled");
        authBtn.setAttribute("aria-disabled", "false");
        authBtn.style.cursor = "pointer";
        authBtn.style.pointerEvents = "auto";
        if (!authBtn.dataset.gm) {
          authBtn.dataset.gm = "1";
          authBtn.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); loginMicrosoft("login"); }, true);
        }
        document.getElementById("discorbit-logout-btn")?.remove();
      } else {
        const label = "Ciao, " + firstName(accRef);
        if (authBtn.textContent !== label) authBtn.textContent = label;
        authBtn.setAttribute("disabled", "true");
        authBtn.setAttribute("aria-disabled", "true");
        authBtn.style.cursor = "default";
        authBtn.style.pointerEvents = "none";
        if (!document.getElementById("discorbit-logout-btn") && authBtn.parentElement) {
          const out = document.createElement("button");
          out.id = "discorbit-logout-btn";
          out.type = "button";
          out.textContent = "Esci";
          out.style.cssText = "margin-left:8px;padding:6px 11px;border-radius:9px;border:1px solid rgba(148,163,184,.4);background:rgba(15,23,42,.9);color:#f8fafc;cursor:pointer;font:600 12px/1 system-ui,sans-serif";
          out.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); logoutToHome(); }, true);
          authBtn.insertAdjacentElement("afterend", out);
        }
      }
    }
    renderProfileCard();
  };

  document.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target.closest("button,a") : null;
    if (!target) return;
    const txt = (target.textContent || "").trim();
    if (!accRef && /Aggiungi a raccolta|Aggiungi a wishlist/i.test(txt)) {
      e.preventDefault(); e.stopPropagation();
      toast("Accedi con Microsoft per salvare dischi.");
      setTimeout(() => loginMicrosoft(/wishlist/i.test(txt) ? "wishlist" : "collection"), 600);
      return;
    }
    if (target.closest("header, nav")) setTimeout(renderProfileCard, 80);
  }, true);

  (async () => {
    try {
      const mod = await import("https://esm.sh/@azure/msal-browser@3.27.0");
      const msal = new mod.PublicClientApplication({
        auth: { clientId: CLIENT_ID, authority: "https://login.microsoftonline.com/common", redirectUri: REDIRECT_URI, postLogoutRedirectUri: REDIRECT_URI },
        cache: { cacheLocation: "localStorage" },
      });
      msalRef = msal;
      await msal.initialize();
      const res = await msal.handleRedirectPromise();
      const loggedOut = (() => { try { return sessionStorage.getItem(LOGGED_OUT_KEY) === "1"; } catch { return false; } })();
      accRef = loggedOut ? null : (res && res.account) || msal.getActiveAccount() || msal.getAllAccounts()[0] || null;
      if (accRef) msal.setActiveAccount(accRef);
      window.__discorbitAccount = accRef;
      installFetch();
      syncHeader();
      setTimeout(syncHeader, 400);
    } catch (err) {
      console.warn("[gate-sync]", err);
      syncHeader();
    }
  })();
})();
