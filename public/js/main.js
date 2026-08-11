// ── public/js/main.js ────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", function () {

  // ── Mobile sidebar toggle ───────────────────────────────────────
  const toggleBtn = document.getElementById("sidebarToggle");
  const sidebar = document.querySelector(".sidebar");
  if (toggleBtn && sidebar) {
    toggleBtn.addEventListener("click", () => sidebar.classList.toggle("show"));
  }

  // ── Confirm before any destructive action ───────────────────────
  document.querySelectorAll("[data-confirm]").forEach((el) => {
    el.addEventListener("submit", function (e) {
      const msg = el.getAttribute("data-confirm") || "Are you sure?";
      if (!confirm(msg)) e.preventDefault();
    });
  });

  // ── Auto-dismiss alerts after 5s ─────────────────────────────────
  document.querySelectorAll(".alert").forEach((el) => {
    setTimeout(() => {
      const alert = bootstrap.Alert.getOrCreateInstance(el);
      if (alert) alert.close();
    }, 5000);
  });

  // ── DYNAMIC LINE ITEMS (used on purchase forms & booking charge forms) ──
  const itemsBody = document.getElementById("itemsBody");
  if (itemsBody) {
    const addRowBtn = document.getElementById("addItemRow");
    const rowTemplate = document.getElementById("itemRowTemplate");

    function recalcRow(row) {
      const qty = parseFloat(row.querySelector(".item-qty").value) || 0;
      const price = parseFloat(row.querySelector(".item-price").value) || 0;
      const taxRate = parseFloat(row.querySelector(".item-tax")?.value) || 0;
      const discount = parseFloat(row.querySelector(".item-discount")?.value) || 0;

      const gross = qty * price;
      const taxAmt = (gross - discount) * (taxRate / 100);
      const total = gross - discount + taxAmt;

      const totalCell = row.querySelector(".item-total");
      if (totalCell) totalCell.textContent = total.toFixed(2);
      return total;
    }

    function recalcAll() {
      let subtotal = 0, taxTotal = 0, discountTotal = 0;
      itemsBody.querySelectorAll("tr").forEach((row) => {
        const qty = parseFloat(row.querySelector(".item-qty")?.value) || 0;
        const price = parseFloat(row.querySelector(".item-price")?.value) || 0;
        const taxRate = parseFloat(row.querySelector(".item-tax")?.value) || 0;
        const discount = parseFloat(row.querySelector(".item-discount")?.value) || 0;
        const gross = qty * price;
        subtotal += gross;
        discountTotal += discount;
        taxTotal += (gross - discount) * (taxRate / 100);
        recalcRow(row);
      });
      const grandTotal = subtotal - discountTotal + taxTotal;

      const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val.toFixed(2); };
      set("sumSubtotal", subtotal);
      set("sumDiscount", discountTotal);
      set("sumTax", taxTotal);
      set("sumTotal", grandTotal);
      const hiddenTotal = document.getElementById("totalInput");
      if (hiddenTotal) hiddenTotal.value = grandTotal.toFixed(2);
    }

    itemsBody.addEventListener("input", (e) => {
      if (e.target.closest("tr")) recalcAll();
    });

    itemsBody.addEventListener("click", (e) => {
      if (e.target.closest(".remove-row")) {
        const row = e.target.closest("tr");
        if (itemsBody.querySelectorAll("tr").length > 1) row.remove();
        recalcAll();
      }
    });

    if (addRowBtn && rowTemplate) {
      addRowBtn.addEventListener("click", () => {
        const clone = rowTemplate.content.cloneNode(true);
        itemsBody.appendChild(clone);
        recalcAll();
      });
    }

    recalcAll();
  }

  // ── BOOKING FORM: auto-fill nightly rate & nights preview ────────
  const roomSelect = document.getElementById("roomSelect");
  const rateInput = document.getElementById("rateInput");
  const checkInInput = document.getElementById("checkInInput");
  const checkOutInput = document.getElementById("checkOutInput");
  const nightsPreview = document.getElementById("nightsPreview");

  function updateNightsPreview() {
    if (!checkInInput || !checkOutInput || !nightsPreview) return;
    const inD = new Date(checkInInput.value);
    const outD = new Date(checkOutInput.value);
    if (checkInInput.value && checkOutInput.value && outD > inD) {
      const nights = Math.round((outD - inD) / (1000 * 60 * 60 * 24));
      const rate = parseFloat(rateInput?.value) || 0;
      nightsPreview.textContent = `${nights} night(s) × ${rate.toFixed(2)} = ${(nights * rate).toFixed(2)}`;
    } else {
      nightsPreview.textContent = "—";
    }
  }

  if (roomSelect && rateInput) {
    roomSelect.addEventListener("change", () => {
      const selected = roomSelect.selectedOptions[0];
      if (selected && selected.dataset.rate) {
        rateInput.value = selected.dataset.rate;
      }
      updateNightsPreview();
    });
  }
  [checkInInput, checkOutInput, rateInput].forEach((el) => {
    if (el) el.addEventListener("input", updateNightsPreview);
  });
  updateNightsPreview();
});
