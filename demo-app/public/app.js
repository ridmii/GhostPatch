const $ = (sel) => document.querySelector(sel);
const money = (cents) => `$${(cents / 100).toFixed(2)}`;

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: res.ok, status: res.status, data: await res.json() };
}

function renderCart(cart) {
  $('[data-testid="cart-count"]').textContent = String(cart.count);
  $("#cart").innerHTML = cart.lines.map((l) => `<li>${l.name} - ${money(l.priceCents)}</li>`).join("");
}

function showShop() {
  $("#login-view").classList.add("hidden");
  $("#shop-view").classList.remove("hidden");
}

async function loadShop() {
  showShop();
  const [items, cart] = await Promise.all([api("GET", "/api/items"), api("GET", "/api/cart")]);
  $("#items").innerHTML = items.data
    .map(
      (i) =>
        `<li>${i.name} - ${money(i.priceCents)} ` +
        `<button data-testid="add-${i.id}" data-item="${i.id}">Add to cart</button></li>`,
    )
    .join("");
  renderCart(cart.data);
}

$("#login-button").addEventListener("click", async () => {
  const res = await api("POST", "/api/login", {
    username: $("#username").value,
    password: $("#password").value,
  });
  if (res.ok) await loadShop();
  else $('[data-testid="login-error"]').textContent = res.data.error;
});

$("#items").addEventListener("click", async (event) => {
  const itemId = event.target.dataset && event.target.dataset.item;
  if (!itemId) return;
  const res = await api("POST", "/api/cart", { itemId });
  if (res.ok) renderCart(res.data);
});

$("#checkout-button").addEventListener("click", async () => {
  try {
    const res = await api("POST", "/api/checkout");
    if (!res.ok) throw new Error(res.data.error);
    const order = res.data;
    const confirmation = $("#confirmation");
    confirmation.textContent = `Order ${order.orderId} placed. Total: ${money(order.summary.total)}`;
    confirmation.classList.remove("hidden");
    renderCart({ lines: [], count: 0 });
  } catch (err) {
    console.error(err);
    window.location.href = "/error";
  }
});

api("GET", "/api/session").then((res) => {
  if (res.data.user) loadShop();
});
