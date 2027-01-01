// Booking when the connection drops. The request may or may not have reached the server, so sending it
// again blindly could book the parcel twice: first look for the parcel, and only send again if it is not there.
const key = (p) => String(p || '').replace(/\D/g, '').slice(-10);

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/** The parcel this form describes, booked by this user, leaving out those already known before booking. */
export const findBooked = (recent, form, knownIds, userId) => recent.find((s) => !knownIds.has(s.id) && s.createdBy === userId
  && key(s.receiver?.phone) === key(form.receiver?.phone)
  && same(s.destCity, form.receiver?.city) && same(s.originCity, form.sender?.city)
  && Math.abs(Number(s.cod || 0) - (form.paymentType === 'cod' ? Number(form.cod) || 0 : 0)) < 1) || null;

/**
 * send(): books, returns { shipment, ... }; its error has `network: true` when the server was not reached.
 * recent(): the newest shipments this user can see. Tries twice. Throws an error with `unsure: true` when it
 * could not find out whether the parcel was booked.
 */
export async function bookSafely({ send, recent, form, knownIds, userId, wait = 4000 }) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await send(); } catch (e) {
      if (!e.network) throw e;
      // Time for a request that did arrive to finish, and for the connection to come back.
      await new Promise((r) => { setTimeout(r, wait); });
      let list;
      try { list = await recent(); } catch {
        e.unsure = true;
        e.message = 'The internet connection dropped, so it is not known if the parcel was booked. Look in the Shipments list before you book it again.';
        throw e;
      }
      const shipment = findBooked(list, form, knownIds, userId);
      if (shipment) return { shipment };
      if (attempt === 2) {
        e.message = 'The internet connection dropped. The parcel was not booked and your details are still here. Press Book shipment again.';
        throw e;
      }
    }
  }
}
