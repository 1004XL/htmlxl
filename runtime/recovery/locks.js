export async function acquireDocumentLock({
	appId,
	documentId,
	env = globalThis,
	onPeerMessage = null,
} = {}) {
	const lockName = `htmlxl:lock:${appId}:${documentId}`;
	const channelName = `htmlxl:ch:${appId}:${documentId}`;

	let channel = null;
	if (typeof env.BroadcastChannel === 'function') {
		try {
			channel = new env.BroadcastChannel(channelName);
			if (typeof onPeerMessage === 'function') {
				channel.addEventListener('message', (ev) =>
					onPeerMessage(ev.data),
				);
			}
		} catch {
			channel = null;
		}
	}

	const closeChannel = () => {
		if (channel) {
			try {
				channel.close();
			} catch {
				// ignore
			}
			channel = null;
		}
	};

	const locks = env.navigator?.locks;
	if (!locks || typeof locks.request !== 'function') {
		// RC05: Never claim exclusive editing guarantee when Web Locks API is unsupported
		return {
			supported: false,
			acquired: true,
			exclusive: false,
			broadcast(msg) {
				try {
					channel?.postMessage(msg);
				} catch {
					// ignore
				}
			},
			release() {
				closeChannel();
			},
		};
	}

	let releaseLockPromise = null;
	const acquired = await new Promise((resolveAcquire) => {
		let settled = false;
		const finish = (val) => {
			if (!settled) {
				settled = true;
				resolveAcquire(val);
			}
		};
		try {
			locks
				.request(
					lockName,
					{ mode: 'exclusive', ifAvailable: true },
					(lock) => {
						if (!lock) {
							finish(false);
							return;
						}
						finish(true);
						return new Promise((resolveHold) => {
							releaseLockPromise = resolveHold;
						});
					},
				)
				.catch(() => finish(false));
		} catch {
			finish(false);
		}
	});

	if (acquired) {
		try {
			channel?.postMessage({ type: 'tab-active', documentId });
		} catch {
			// ignore
		}
	}

	return {
		supported: true,
		acquired,
		exclusive: acquired,
		broadcast(msg) {
			try {
				channel?.postMessage(msg);
			} catch {
				// ignore
			}
		},
		release() {
			if (releaseLockPromise) {
				const fn = releaseLockPromise;
				releaseLockPromise = null;
				fn();
			}
			closeChannel();
		},
	};
}
