const searchInput = document.getElementById("search");
const bookCards = Array.from(document.querySelectorAll(".book-card"));
const emptyState = document.getElementById("empty-state");
const cartCount = document.getElementById("cart-count");
const toast = document.getElementById("toast");
const cartDialog = document.getElementById("cart-dialog");
const cartItemsList = document.getElementById("cart-items");
const cartEmpty = document.getElementById("cart-empty");
const cartTotal = document.getElementById("cart-total");
const checkoutForm = document.getElementById("checkout-form");
const checkoutMessage = document.getElementById("checkout-message");
const ordersDialog = document.getElementById("orders-dialog");
const ordersList = document.getElementById("orders-list");
const ordersEmpty = document.getElementById("orders-empty");
const placeOrderButton = document.getElementById("place-order");
let toastTimer;
let currentCart = null;

async function requestJson(url, options = {}) {
	let response;
	try {
		response = await fetch(url, options);
	} catch {
		throw new Error("Cannot reach the bookshop server. Start it with `node server.js` and open http://localhost:3000.");
	}

	const responseText = await response.text();
	let data = null;
	if (responseText) {
		try {
			data = JSON.parse(responseText);
		} catch {
			throw new Error(
				`Server returned an invalid response (HTTP ${response.status}). Open the site through the Node.js server.`,
			);
		}
	}

	if (!response.ok) {
		const method = options.method || "GET";
		const allowedMethods = response.headers.get("allow");
		const methodHint = response.status === 405
			? ` ${method} ${url} is not allowed${allowedMethods ? `; allowed: ${allowedMethods}` : ""}.`
			: "";
		throw new Error(data?.error || `Request failed (HTTP ${response.status}).${methodHint}`);
	}

	if (data === null) {
		throw new Error("Server returned an empty response.");
	}

	return data;
}

function formatPrice(amount) {
	return new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
	}).format(amount);
}

function showToast(message) {
	toast.textContent = message;
	toast.classList.add("show");
	window.clearTimeout(toastTimer);
	toastTimer = window.setTimeout(() => {
		toast.classList.remove("show");
	}, 2200);
}

function renderCart(cart) {
	currentCart = cart;
	cartCount.textContent = cart.itemCount;
	cartTotal.textContent = formatPrice(cart.totalPrice);
	cartItemsList.replaceChildren();
	cartEmpty.hidden = cart.items.length > 0;
	checkoutForm.hidden = cart.items.length === 0;

	cart.items.forEach((item) => {
		const row = document.createElement("li");
		row.className = "cart-line";

		const description = document.createElement("div");
		const title = document.createElement("h3");
		title.className = "cart-line-title";
		title.textContent = item.title;

		const details = document.createElement("p");
		details.className = "cart-line-details";
		details.textContent = `${item.quantity} × ${formatPrice(item.unitPrice)}`;
		description.append(title, details);

		const lineTotal = document.createElement("span");
		lineTotal.className = "cart-line-total";
		lineTotal.textContent = formatPrice(item.lineTotal);

		const removeButton = document.createElement("button");
		removeButton.className = "remove-item";
		removeButton.type = "button";
		removeButton.textContent = "Remove";
		removeButton.addEventListener("click", async () => {
			removeButton.disabled = true;
			try {
				const updatedCart = await requestJson(
					`/api/cart/items/${encodeURIComponent(item.bookId)}`,
					{ method: "DELETE" },
				);
				renderCart(updatedCart);
			} catch (error) {
				removeButton.disabled = false;
				showToast(`Could not remove book: ${error.message}`);
			}
		});

		row.append(description, lineTotal, removeButton);
		cartItemsList.append(row);
	});
}

async function loadCart() {
	const cart = await requestJson("/api/cart");
	renderCart(cart);
}

function renderOrders(orders) {
	ordersList.replaceChildren();
	ordersEmpty.hidden = orders.length > 0;

	orders.forEach((order) => {
		const card = document.createElement("li");
		card.className = "order-card";

		const header = document.createElement("div");
		header.className = "order-card-header";
		const title = document.createElement("h3");
		title.textContent = `Order #${order.id}`;
		const total = document.createElement("strong");
		total.textContent = formatPrice(order.total);
		header.append(title, total);

		const placedDate = new Date(`${order.createdAt.replace(" ", "T")}Z`);
		const date = document.createElement("p");
		date.className = "order-date";
		date.textContent = `Placed ${Number.isNaN(placedDate.getTime())
			? order.createdAt
			: placedDate.toLocaleString()}`;

		const status = document.createElement("p");
		status.className = "order-status";
		const statusMessages = {
			payment_pending: "Payment pending in Stripe Checkout.",
			paid_test: "Stripe test payment confirmed — no real charge; this demo does not arrange shipping.",
			checkout_failed: "Checkout could not start — your bag is unchanged.",
			demo_not_paid: "Demo order unpaid — no delivery is scheduled.",
		};
		status.textContent = statusMessages[order.paymentStatus] || order.paymentStatus;

		const items = document.createElement("ul");
		items.className = "order-items";
		order.items.forEach((item) => {
			const listItem = document.createElement("li");
			listItem.textContent = `${item.title} × ${item.quantity} — ${formatPrice(item.unitPrice)} each`;
			items.append(listItem);
		});

		card.append(header, date, status, items);
		ordersList.append(card);
	});
}

async function loadOrders() {
	const result = await requestJson("/api/orders");
	renderOrders(result.orders);
}

document.getElementById("open-cart").addEventListener("click", async () => {
	checkoutMessage.textContent = "";
	cartDialog.showModal();
	try {
		await loadCart();
	} catch (error) {
		showToast(`Could not load your bag: ${error.message}`);
	}
});

document.getElementById("close-cart").addEventListener("click", () => {
	cartDialog.close();
});

cartDialog.addEventListener("click", (event) => {
	if (event.target === cartDialog) cartDialog.close();
});

document.getElementById("open-orders").addEventListener("click", async () => {
	ordersDialog.showModal();
	try {
		await loadOrders();
	} catch (error) {
		showToast(`Could not load orders: ${error.message}`);
	}
});

document.getElementById("close-orders").addEventListener("click", () => {
	ordersDialog.close();
});

ordersDialog.addEventListener("click", (event) => {
	if (event.target === ordersDialog) ordersDialog.close();
});

let searchRequest = 0;

searchInput.addEventListener("input", async () => {
	const query = searchInput.value.trim().toLowerCase();
	const currentRequest = ++searchRequest;

	try {
		const result = await requestJson(`/api/books?q=${encodeURIComponent(query)}`);
		if (currentRequest !== searchRequest) return;

		const matchingIds = new Set(result.books.map((book) => book.id));
		let visibleBooks = 0;

		bookCards.forEach((card) => {
			const matches = matchingIds.has(card.dataset.bookId);
			card.hidden = !matches;
			if (matches) visibleBooks += 1;
		});

		emptyState.classList.toggle("is-visible", visibleBooks === 0);
	} catch (error) {
		if (currentRequest === searchRequest) {
			showToast(`Could not search books: ${error.message}`);
		}
	}
});

loadCart()
	.catch((error) => {
		showToast(`Could not load your bag: ${error.message}`);
	});

const checkoutQuery = new URLSearchParams(window.location.search);
const checkoutResult = checkoutQuery.get("checkout");
if (checkoutResult === "success") {
	const stripeSessionId = checkoutQuery.get("session_id");
	window.history.replaceState({}, "", window.location.pathname + window.location.hash);
	if (!stripeSessionId) {
		showToast("Stripe returned without a checkout session ID.");
	} else {
		requestJson(`/api/checkout/complete?session_id=${encodeURIComponent(stripeSessionId)}`)
			.then(async (result) => {
				renderCart(result.cart);
				showToast(`${result.message} Order #${result.order.id}.`);
				ordersDialog.showModal();
				try {
					await loadOrders();
				} catch (error) {
					showToast(`Payment confirmed, but orders could not load: ${error.message}`);
				}
			})
			.catch((error) => {
				showToast(`Could not confirm Stripe payment: ${error.message}`);
			});
	}
} else if (checkoutResult === "cancelled") {
	window.history.replaceState({}, "", window.location.pathname + window.location.hash);
	showToast("Checkout was cancelled. Your bag has not been cleared.");
}

document.querySelectorAll(".add-button").forEach((button) => {
	button.addEventListener("click", async () => {
		const card = button.closest(".book-card");
		button.disabled = true;

		try {
			const cart = await requestJson("/api/cart/items", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ bookId: card.dataset.bookId }),
			});
			renderCart(cart);
			showToast(`${card.dataset.title} added to your bag`);
		} catch (error) {
			showToast(`Could not add book: ${error.message}`);
		} finally {
			button.disabled = false;
		}
	});
});

checkoutForm.addEventListener("submit", async (event) => {
	event.preventDefault();
	if (!currentCart || currentCart.itemCount === 0) {
		checkoutMessage.textContent = "Add a book to your bag before checking out.";
		return;
	}

	placeOrderButton.disabled = true;
	checkoutMessage.textContent = "";
	const formData = new FormData(checkoutForm);
	const customer = {
		name: formData.get("name"),
		email: formData.get("email"),
		address: formData.get("address"),
	};
	try {
		const result = await requestJson("/api/checkout/session", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(customer),
		});
		window.location.assign(result.checkoutUrl);
	} catch (error) {
		checkoutMessage.textContent = error.message;
	} finally {
		placeOrderButton.disabled = false;
	}
});
