const http = require("node:http");
const { createHmac, randomUUID, timingSafeEqual } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");

const publicDirectory = __dirname;
const port = Number(process.env.PORT) || 3000;
const sessionCookie = "bookshop_session";
const database = new DatabaseSync(path.join(__dirname, "bookshop.sqlite"));

database.exec(`
	PRAGMA foreign_keys = ON;

	CREATE TABLE IF NOT EXISTS books (
		id TEXT PRIMARY KEY,
		title TEXT NOT NULL,
		author TEXT NOT NULL,
		category TEXT NOT NULL,
		price REAL NOT NULL CHECK (price >= 0)
	);

	CREATE TABLE IF NOT EXISTS cart_sessions (
		id TEXT PRIMARY KEY,
		created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
	);

	CREATE TABLE IF NOT EXISTS cart_items (
		session_id TEXT NOT NULL REFERENCES cart_sessions(id) ON DELETE CASCADE,
		book_id TEXT NOT NULL REFERENCES books(id),
		quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
		PRIMARY KEY (session_id, book_id)
	);

	CREATE TABLE IF NOT EXISTS orders (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		session_id TEXT NOT NULL REFERENCES cart_sessions(id),
		customer_name TEXT NOT NULL,
		email TEXT NOT NULL,
		shipping_address TEXT NOT NULL,
		total_amount REAL NOT NULL CHECK (total_amount >= 0),
		payment_status TEXT NOT NULL DEFAULT 'demo_not_paid',
		stripe_session_id TEXT,
		created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
	);

	CREATE TABLE IF NOT EXISTS order_items (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
		book_id TEXT NOT NULL REFERENCES books(id),
		title TEXT NOT NULL,
		unit_price REAL NOT NULL CHECK (unit_price >= 0),
		quantity INTEGER NOT NULL CHECK (quantity > 0)
	);
`);

const orderColumns = database.prepare("PRAGMA table_info(orders)").all();
if (!orderColumns.some((column) => column.name === "stripe_session_id")) {
	database.exec("ALTER TABLE orders ADD COLUMN stripe_session_id TEXT");
}
database.exec(`
	CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_stripe_session_id
	ON orders (stripe_session_id)
	WHERE stripe_session_id IS NOT NULL
`);

const seedBook = database.prepare(`
	INSERT INTO books (id, title, author, category, price)
	VALUES (?, ?, ?, ?, ?)
	ON CONFLICT(id) DO UPDATE SET
		title = excluded.title,
		author = excluded.author,
		category = excluded.category,
		price = excluded.price
`);

[
	["hidden-garden", "The Hidden Garden", "Mira Ellis", "fiction", 18],
	["small-things", "A Map of Small Things", "Jonah Reed", "fiction", 22],
	["art-of-noticing", "The Art of Noticing", "Clara Bennett", "nonfiction", 16.5],
	["wildflower-words", "Wildflower Words", "June Parker", "poetry", 14],
].forEach((book) => seedBook.run(...book));

const searchBooks = database.prepare(`
	SELECT id, title, author, category, price
	FROM books
	WHERE instr(lower(title || ' ' || author || ' ' || category), ?) > 0
	ORDER BY title
`);
const findBook = database.prepare("SELECT id FROM books WHERE id = ?");
const findSession = database.prepare("SELECT id FROM cart_sessions WHERE id = ?");
const createSession = database.prepare("INSERT INTO cart_sessions (id) VALUES (?)");
const addCartItem = database.prepare(`
	INSERT INTO cart_items (session_id, book_id, quantity)
	VALUES (?, ?, 1)
	ON CONFLICT(session_id, book_id) DO UPDATE
	SET quantity = quantity + 1
`);
const removeCartItem = database.prepare(
	"DELETE FROM cart_items WHERE session_id = ? AND book_id = ?",
);
const insertOrder = database.prepare(`
	INSERT INTO orders (
		session_id, customer_name, email, shipping_address, total_amount, payment_status
	)
	VALUES (?, ?, ?, ?, ?, ?)
`);
const saveStripeSession = database.prepare(`
	UPDATE orders SET stripe_session_id = ?
	WHERE id = ? AND session_id = ?
`);
const getOrderForSession = database.prepare(`
	SELECT
		id,
		total_amount AS total,
		payment_status AS paymentStatus,
		stripe_session_id AS stripeSessionId
	FROM orders
	WHERE id = ? AND session_id = ?
`);
const setOrderPaymentStatus = database.prepare(`
	UPDATE orders SET payment_status = ?
	WHERE id = ? AND session_id = ?
`);
const insertOrderItem = database.prepare(`
	INSERT INTO order_items (order_id, book_id, title, unit_price, quantity)
	VALUES (?, ?, ?, ?, ?)
`);
const removeFullyPurchasedItems = database.prepare(`
	DELETE FROM cart_items
	WHERE session_id = ?
	AND EXISTS (
		SELECT 1
		FROM order_items
		WHERE order_items.order_id = ?
		AND order_items.book_id = cart_items.book_id
		AND order_items.quantity >= cart_items.quantity
	)
`);
const decrementPurchasedItems = database.prepare(`
	UPDATE cart_items
	SET quantity = quantity - (
		SELECT order_items.quantity
		FROM order_items
		WHERE order_items.order_id = ?
		AND order_items.book_id = cart_items.book_id
	)
	WHERE session_id = ?
	AND EXISTS (
		SELECT 1
		FROM order_items
		WHERE order_items.order_id = ?
		AND order_items.book_id = cart_items.book_id
		AND order_items.quantity < cart_items.quantity
	)
`);
const getCartItems = database.prepare(`
	SELECT
		books.id AS bookId,
		books.title,
		cart_items.quantity,
		books.price AS unitPrice,
		ROUND(books.price * cart_items.quantity, 2) AS lineTotal
	FROM cart_items
	JOIN books ON books.id = cart_items.book_id
	WHERE cart_items.session_id = ?
	ORDER BY books.title
`);
const getCartSummary = database.prepare(`
	SELECT
		COALESCE(SUM(cart_items.quantity), 0) AS itemCount,
		COALESCE(ROUND(SUM(books.price * cart_items.quantity), 2), 0) AS totalPrice
	FROM cart_items
	JOIN books ON books.id = cart_items.book_id
	WHERE cart_items.session_id = ?
`);
const getOrders = database.prepare(`
	SELECT
		id,
		total_amount AS total,
		payment_status AS paymentStatus,
		created_at AS createdAt
	FROM orders
	WHERE session_id = ?
	ORDER BY id DESC
`);
const getOrderItems = database.prepare(`
	SELECT title, quantity, unit_price AS unitPrice
	FROM order_items
	WHERE order_id = ?
	ORDER BY id
`);

const staticFiles = new Map([
	["/", ["index.html", "text/html; charset=utf-8"]],
	["/index.html", ["index.html", "text/html; charset=utf-8"]],
	["/style.css", ["style.css", "text/css; charset=utf-8"]],
	["/script.js", ["script.js", "text/javascript; charset=utf-8"]],
]);

function sendJson(response, statusCode, data) {
	response.writeHead(statusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
	});
	response.end(JSON.stringify(data));
}

function getSessionId(request, response) {
	const cookieHeader = request.headers.cookie || "";
	const cookieMatch = cookieHeader.match(
		new RegExp(`(?:^|;\\s*)${sessionCookie}=([a-f0-9]{32})(?:;|$)`),
	);
	let sessionId = cookieMatch?.[1];
	const sessionExists = sessionId && findSession.get(sessionId);

	if (!sessionExists) {
		sessionId = randomUUID().replaceAll("-", "");
		createSession.run(sessionId);

		const secureCookie = process.env.NODE_ENV === "production" ? "; Secure" : "";
		response.setHeader(
			"Set-Cookie",
			`${sessionCookie}=${sessionId}; HttpOnly; SameSite=Lax; Path=/${secureCookie}`,
		);
	}

	return sessionId;
}

function getCartResponse(sessionId) {
	return {
		items: getCartItems.all(sessionId),
		...getCartSummary.get(sessionId),
	};
}

function getStripeSecretKey() {
	const secretKey = process.env.STRIPE_SECRET_KEY;
	if (!secretKey || !secretKey.startsWith("sk_test_")) {
		const error = new Error(
			"Stripe test mode is not configured. Set STRIPE_SECRET_KEY to your Stripe test secret key.",
		);
		error.statusCode = 503;
		throw error;
	}
	return secretKey;
}

function getApplicationOrigin() {
	const configuredUrl = process.env.APP_BASE_URL || `http://localhost:${port}`;
	const appUrl = new URL(configuredUrl);
	const isLocal = appUrl.hostname === "localhost" || appUrl.hostname === "127.0.0.1";
	if (
		(appUrl.protocol !== "https:" && !isLocal) ||
		appUrl.pathname !== "/" ||
		appUrl.search ||
		appUrl.hash
	) {
		const error = new Error(
			"APP_BASE_URL must be an HTTPS origin (localhost is allowed for development).",
		);
		error.statusCode = 500;
		throw error;
	}
	return appUrl.origin;
}

async function stripeRequest(endpoint, options = {}) {
	const secretKey = getStripeSecretKey();
	let response;
	try {
		response = await fetch(`https://api.stripe.com${endpoint}`, {
			...options,
			headers: {
				Authorization: `Bearer ${secretKey}`,
				...options.headers,
			},
		});
	} catch {
		const error = new Error("Could not reach Stripe. Check the server's network connection.");
		error.statusCode = 502;
		throw error;
	}

	const responseText = await response.text();
	let result = {};
	if (responseText) {
		try {
			result = JSON.parse(responseText);
		} catch {
			const error = new Error("Stripe returned an invalid response.");
			error.statusCode = 502;
			throw error;
		}
	}
	if (!response.ok) {
		const error = new Error(result.error?.message || "Stripe could not complete the request.");
		error.statusCode = 502;
		throw error;
	}
	return result;
}

function createPendingOrder(sessionId, customer) {
	const items = getCartItems.all(sessionId);
	if (items.length === 0) {
		const error = new Error("Your bag is empty.");
		error.statusCode = 409;
		throw error;
	}

	const { totalPrice } = getCartSummary.get(sessionId);
	database.exec("BEGIN IMMEDIATE");
	try {
		const result = insertOrder.run(
			sessionId,
			customer.name,
			customer.email,
			customer.address,
			totalPrice,
			"payment_pending",
		);
		const orderId = Number(result.lastInsertRowid);
		items.forEach((item) => {
			insertOrderItem.run(
				orderId,
				item.bookId,
				item.title,
				item.unitPrice,
				item.quantity,
			);
		});
		database.exec("COMMIT");
		return { id: orderId, total: totalPrice, items };
	} catch (error) {
		database.exec("ROLLBACK");
		throw error;
	}
}

async function createStripeCheckoutSession(sessionId, customer, order) {
	const origin = getApplicationOrigin();
	const form = new URLSearchParams({
		mode: "payment",
		success_url: `${origin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
		cancel_url: `${origin}/?checkout=cancelled&order_id=${order.id}`,
		client_reference_id: sessionId,
		customer_email: customer.email,
		"metadata[order_id]": String(order.id),
	});

	order.items.forEach((item, index) => {
		form.set(`line_items[${index}][price_data][currency]`, "usd");
		form.set(`line_items[${index}][price_data][product_data][name]`, item.title);
		form.set(
			`line_items[${index}][price_data][unit_amount]`,
			String(Math.round(item.unitPrice * 100)),
		);
		form.set(`line_items[${index}][quantity]`, String(item.quantity));
	});

	return stripeRequest("/v1/checkout/sessions", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: form.toString(),
	});
}

function finalizePaidOrder(orderId, sessionId) {
	const order = getOrderForSession.get(orderId, sessionId);
	if (!order) {
		const error = new Error("The Stripe checkout session does not match an order.");
		error.statusCode = 404;
		throw error;
	}

	if (order.paymentStatus !== "paid_test") {
		database.exec("BEGIN IMMEDIATE");
		try {
			setOrderPaymentStatus.run("paid_test", orderId, sessionId);
			removeFullyPurchasedItems.run(sessionId, orderId);
			decrementPurchasedItems.run(orderId, sessionId, orderId);
			database.exec("COMMIT");
		} catch (error) {
			database.exec("ROLLBACK");
			throw error;
		}
	}

	return {
		order: { id: orderId, total: order.total, paymentStatus: "paid_test" },
		cart: getCartResponse(sessionId),
		message: "Stripe test payment confirmed. No real charge was made.",
	};
}

async function verifyStripeCheckout(sessionId, stripeSessionId) {
	if (!/^cs_test_[a-zA-Z0-9]+$/.test(stripeSessionId || "")) {
		const error = new Error("Invalid Stripe test checkout session.");
		error.statusCode = 400;
		throw error;
	}

	const checkout = await stripeRequest(
		`/v1/checkout/sessions/${encodeURIComponent(stripeSessionId)}`,
	);
	const orderId = Number(checkout.metadata?.order_id);
	const order = Number.isSafeInteger(orderId)
		? getOrderForSession.get(orderId, sessionId)
		: undefined;
	if (
		!order ||
		order.stripeSessionId !== checkout.id ||
		checkout.client_reference_id !== sessionId
	) {
		const error = new Error("The Stripe checkout session does not match this order.");
		error.statusCode = 404;
		throw error;
	}

	if (checkout.status !== "complete" || checkout.payment_status !== "paid") {
		return {
			order: { id: orderId, total: order.total, paymentStatus: order.paymentStatus },
			cart: getCartResponse(sessionId),
			message: "Stripe has not confirmed payment yet.",
		};
	}

	return finalizePaidOrder(orderId, sessionId);
}

function getOrdersForSession(sessionId) {
	return getOrders.all(sessionId).map((order) => ({
		...order,
		items: getOrderItems.all(order.id),
	}));
}

async function readJsonBody(request) {
	const rawBody = await readRawBody(request, 1024);
	try {
		return JSON.parse(rawBody.toString("utf8"));
	} catch {
		const error = new Error("Request body must be valid JSON.");
		error.statusCode = 400;
		throw error;
	}
}

async function readRawBody(request, maxBytes) {
	const chunks = [];
	let size = 0;

	for await (const chunk of request) {
		size += chunk.length;
		if (size > maxBytes) {
			const error = new Error("Request body is too large.");
			error.statusCode = 413;
			throw error;
		}
		chunks.push(chunk);
	}

	return Buffer.concat(chunks);
}

function isValidStripeSignature(rawBody, signatureHeader, webhookSecret) {
	if (!signatureHeader) return false;
	const parts = signatureHeader.split(",");
	const timestampPart = parts.find((part) => part.startsWith("t="));
	const timestamp = Number(timestampPart?.slice(2));
	if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) {
		return false;
	}

	const expectedSignature = createHmac("sha256", webhookSecret)
		.update(`${timestamp}.`)
		.update(rawBody)
		.digest();
	return parts
		.filter((part) => part.startsWith("v1="))
		.some((part) => {
			const signature = Buffer.from(part.slice(3), "hex");
			return signature.length === expectedSignature.length &&
				timingSafeEqual(signature, expectedSignature);
		});
}

async function serveStaticFile(request, response, pathname) {
	const fileDetails = staticFiles.get(pathname);
	if (!fileDetails) {
		sendJson(response, 404, { error: "Not found." });
		return;
	}

	if (request.method !== "GET" && request.method !== "HEAD") {
		response.setHeader("Allow", "GET, HEAD");
		sendJson(response, 405, { error: "Method not allowed." });
		return;
	}

	const [filename, contentType] = fileDetails;
	const filePath = path.join(publicDirectory, filename);

	try {
		const content = await readFile(filePath);
		response.writeHead(200, {
			"Content-Type": contentType,
			"Cache-Control": "no-cache",
			"X-Content-Type-Options": "nosniff",
		});
		response.end(request.method === "HEAD" ? undefined : content);
	} catch (error) {
		console.error(`Unable to serve ${filename}:`, error);
		sendJson(response, 500, { error: "Unable to load the website file." });
	}
}

async function handleRequest(request, response) {
	const url = new URL(request.url, "http://localhost");

	if (url.pathname === "/api/books") {
		if (request.method !== "GET") {
			response.setHeader("Allow", "GET");
			sendJson(response, 405, { error: "Method not allowed." });
			return;
		}

		const query = (url.searchParams.get("q") || "").trim().toLowerCase();
		sendJson(response, 200, { books: searchBooks.all(query) });
		return;
	}

	if (url.pathname === "/api/cart") {
		if (request.method !== "GET") {
			response.setHeader("Allow", "GET");
			sendJson(response, 405, { error: "Method not allowed." });
			return;
		}

		const sessionId = getSessionId(request, response);
		sendJson(response, 200, getCartResponse(sessionId));
		return;
	}

	if (url.pathname === "/api/cart/items") {
		if (request.method !== "POST") {
			response.setHeader("Allow", "POST");
			sendJson(response, 405, { error: "Method not allowed." });
			return;
		}

		const body = await readJsonBody(request);
		if (
			!body ||
			typeof body.bookId !== "string" ||
			!findBook.get(body.bookId)
		) {
			sendJson(response, 400, { error: "Choose a valid book." });
			return;
		}

		const sessionId = getSessionId(request, response);
		addCartItem.run(sessionId, body.bookId);
		sendJson(response, 200, getCartResponse(sessionId));
		return;
	}

	const cartItemMatch = url.pathname.match(/^\/api\/cart\/items\/([^/]+)$/);
	if (cartItemMatch) {
		if (request.method !== "DELETE") {
			response.setHeader("Allow", "DELETE");
			sendJson(response, 405, { error: "Method not allowed." });
			return;
		}

		let bookId;
		try {
			bookId = decodeURIComponent(cartItemMatch[1]);
		} catch {
			sendJson(response, 400, { error: "Invalid book ID." });
			return;
		}

		const sessionId = getSessionId(request, response);
		const result = removeCartItem.run(sessionId, bookId);
		if (result.changes === 0) {
			sendJson(response, 404, { error: "That book is not in your bag." });
			return;
		}

		sendJson(response, 200, getCartResponse(sessionId));
		return;
	}

	if (url.pathname === "/api/orders") {
		if (request.method !== "GET") {
			response.setHeader("Allow", "GET");
			sendJson(response, 405, { error: "Method not allowed." });
			return;
		}

		const sessionId = getSessionId(request, response);
		sendJson(response, 200, { orders: getOrdersForSession(sessionId) });
		return;
	}

	if (url.pathname === "/api/checkout/session") {
		if (request.method !== "POST") {
			response.setHeader("Allow", "POST");
			sendJson(response, 405, { error: "Method not allowed." });
			return;
		}

		const body = await readJsonBody(request);
		const customer = {
			name: typeof body?.name === "string" ? body.name.trim() : "",
			email: typeof body?.email === "string" ? body.email.trim() : "",
			address: typeof body?.address === "string" ? body.address.trim() : "",
		};
		const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email);
		if (
			customer.name.length < 1 ||
			customer.name.length > 100 ||
			!validEmail ||
			customer.email.length > 254 ||
			customer.address.length < 1 ||
			customer.address.length > 500
		) {
			sendJson(response, 400, {
				error: "Enter a valid name, email address, and shipping address.",
			});
			return;
		}

		getStripeSecretKey();
		const sessionId = getSessionId(request, response);
		const order = createPendingOrder(sessionId, customer);
		try {
			const checkout = await createStripeCheckoutSession(sessionId, customer, order);
			const checkoutUrl = new URL(checkout.url);
			if (
				!checkout.id ||
				checkoutUrl.protocol !== "https:" ||
				checkoutUrl.hostname !== "checkout.stripe.com"
			) {
				throw new Error("Stripe returned an invalid Checkout URL.");
			}
			saveStripeSession.run(checkout.id, order.id, sessionId);
			sendJson(response, 201, { checkoutUrl: checkout.url, orderId: order.id });
		} catch (error) {
			setOrderPaymentStatus.run("checkout_failed", order.id, sessionId);
			throw error;
		}
		return;
	}

	if (url.pathname === "/api/checkout/complete") {
		if (request.method !== "GET") {
			response.setHeader("Allow", "GET");
			sendJson(response, 405, { error: "Method not allowed." });
			return;
		}

		const stripeSessionId = url.searchParams.get("session_id");
		if (!stripeSessionId) {
			sendJson(response, 400, { error: "Missing Stripe checkout session ID." });
			return;
		}
		const sessionId = getSessionId(request, response);
		sendJson(response, 200, await verifyStripeCheckout(sessionId, stripeSessionId));
		return;
	}

	if (url.pathname === "/api/stripe/webhook") {
		if (request.method !== "POST") {
			response.setHeader("Allow", "POST");
			sendJson(response, 405, { error: "Method not allowed." });
			return;
		}

		const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
		if (!webhookSecret) {
			sendJson(response, 503, { error: "Stripe webhook is not configured." });
			return;
		}
		const rawBody = await readRawBody(request, 1_000_000);
		if (!isValidStripeSignature(rawBody, request.headers["stripe-signature"], webhookSecret)) {
			sendJson(response, 400, { error: "Invalid Stripe webhook signature." });
			return;
		}

		let event;
		try {
			event = JSON.parse(rawBody.toString("utf8"));
		} catch {
			sendJson(response, 400, { error: "Invalid webhook event." });
			return;
		}
		if (
			(event.type === "checkout.session.completed" ||
				event.type === "checkout.session.async_payment_succeeded") &&
			event.data?.object?.payment_status === "paid"
		) {
			const checkout = event.data.object;
			const orderId = Number(checkout.metadata?.order_id);
			const sessionId = checkout.client_reference_id;
			const order = typeof sessionId === "string" && Number.isSafeInteger(orderId)
				? getOrderForSession.get(orderId, sessionId)
				: undefined;
			if (!order || order.stripeSessionId !== checkout.id) {
				sendJson(response, 404, { error: "No matching order found for this payment." });
				return;
			}
			finalizePaidOrder(orderId, sessionId);
		}
		sendJson(response, 200, { received: true });
		return;
	}

	if (url.pathname.startsWith("/api/")) {
		sendJson(response, 404, { error: "API endpoint not found." });
		return;
	}

	await serveStaticFile(request, response, url.pathname);
}

const server = http.createServer((request, response) => {
	handleRequest(request, response).catch((error) => {
		console.error("Request failed:", error);
		if (!response.headersSent) {
			sendJson(response, error.statusCode || 500, {
				error: error.statusCode ? error.message : "The request could not be completed.",
			});
		} else {
			response.destroy();
		}
	});
});

server.listen(port, () => {
	console.log(`Bookshop server is running at http://localhost:${port}`);
});