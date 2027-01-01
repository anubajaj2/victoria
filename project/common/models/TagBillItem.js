'use strict';

var checkTagBillRole = require('../../server/lib/tag-bill-auth');

/**
 * Tag printing bill service.
 *
 * TagBillItem holds the lines of the single open (current) bill.
 * TagBillHistory holds the lines of old bills, moved there by clearBill.
 * BillDate + BillNo identify a bill. BillNo restarts every day: 1, 2, 3, ... per BillDate.
 *
 *   GET  /api/TagBillItems/currentBill?date=YYYY-MM-DD
 *        -> open bill { BillDate, BillNo, items }, or an empty bill with the next number for that date
 *   POST /api/TagBillItems/saveBill  { BillDate, BillNo, BillNoDate, items }
 *        -> replaces the open bill lines. BillNo + BillNoDate are the number the screen holds and the date it
 *           was issued for (stale check). If BillDate differs from BillNoDate the bill gets the next number of BillDate.
 *   POST /api/TagBillItems/clearBill { BillNo, BillNoDate, NextDate } -> moves the open bill to TagBillHistory,
 *        returns the empty bill for NextDate
 *
 * Weights are rounded to 3 decimals and NetWt = GrossWt - LessWt is always recalculated here.
 * S/Others is either an amount (Others) or a HUID text ("HUID" / "HUID#1234", Others = 0).
 * Only AppUser roles Admin and Biller may call these (server/lib/tag-bill-auth.js).
 */
module.exports = function(TagBillItem) {

	var STAMPS = ['22K', '20K', '18K'];

	// S/Others holds either an amount (Others) or a HUID: "HUID" or "HUID#number" (up to 8 letters/digits).
	// Older lines stored HUID as true. Returns "" when there is no (valid) HUID.
	function toHuid(value) {
		if (value === true) {
			return 'HUID';
		}
		var huid = String(value || '').toUpperCase().replace(/\s+/g, '').replace(/#$/, '');
		return /^HUID(#[A-Z0-9]{1,8})?$/.test(huid) ? huid : '';
	}

	function round(value, decimals) {
		var num = Number(value);
		if (!isFinite(num)) {
			return 0;
		}
		var factor = Math.pow(10, decimals);
		return Math.round((num + (num >= 0 ? Number.EPSILON : -Number.EPSILON)) * factor) / factor;
	}

	function httpError(status, message) {
		var err = new Error(message);
		err.statusCode = status;
		return err;
	}

	function staleError(key) {
		return httpError(409, 'BILL_CHANGED: Bill ' + key.BillNo + ' of ' + key.BillDate + ' is now open, reload the screen');
	}

	// 'YYYY-MM-DD' -> Date at UTC midnight, so the stored day never shifts with the time zone
	function toBillDate(value) {
		var str = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
			return null;
		}
		var date = new Date(str + 'T00:00:00.000Z');
		return isNaN(date.getTime()) ? null : date;
	}

	function dateKey(date) {
		return date ? new Date(date).toISOString().slice(0, 10) : null;
	}

	// server's local calendar day, used only when the screen sends no date
	function today() {
		var d = new Date();
		return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
	}

	function userOf(req) {
		return req && req.accessToken ? String(req.accessToken.userId) : 'null';
	}

	function toClientItem(rec) {
		return {
			LineNo: rec.LineNo,
			Material: rec.Material || '',
			ItemCode: rec.ItemCode || '',
			ItemName: rec.ItemName || '',
			Remark: rec.Remark || '',
			Stamp: rec.Stamp || '22K',
			GrossWt: rec.GrossWt || 0,
			LessWt: rec.LessWt || 0,
			NetWt: rec.NetWt || 0,
			Others: rec.Others || 0,
			HUID: toHuid(rec.HUID)
		};
	}

	/* ---------- bill numbers (per day) ---------- */

	// Last cleared bill number of each day, kept in its own document so a number is never
	// handed out again after old bills are deleted on the Old Bills screen
	function counterCollection() {
		// plain collection, not a LoopBack model
		return TagBillItem.getDataSource().connector.db.collection('TagBillCounter');
	}

	function counterId(date) {
		return 'TagBillNo:' + dateKey(date);
	}

	function readCounter(date, cb) {
		counterCollection().findOne({ _id: counterId(date) }, function(err, doc) {
			cb(err, doc && doc.value ? doc.value : 0);
		});
	}

	function raiseCounter(date, billNo, cb) {
		counterCollection().updateOne({ _id: counterId(date) }, { $max: { value: billNo } }, { upsert: true }, function(err) {
			cb(err);
		});
	}

	// Highest bill number used on that day: open bill, history and the counter
	function maxBillNo(date, cb) {
		var History = TagBillItem.app.models.TagBillHistory;
		var q = { where: { BillDate: date }, order: 'BillNo DESC', fields: { BillNo: true } };
		TagBillItem.findOne(q, function(err, cur) {
			if (err) return cb(err);
			History.findOne(q, function(err2, old) {
				if (err2) return cb(err2);
				readCounter(date, function(err3, counter) {
					if (err3) return cb(err3);
					cb(null, Math.max(cur ? cur.BillNo : 0, old ? old.BillNo : 0, counter));
				});
			});
		});
	}

	// was this bill number of that day already cleared (it may have been deleted from history since)?
	function isUsed(date, billNo, cb) {
		if (!date || !billNo) {
			return cb(null, false);
		}
		TagBillItem.app.models.TagBillHistory.findOne({ where: { BillDate: date, BillNo: billNo }, fields: { id: true } }, function(err, old) {
			if (err) return cb(err);
			if (old) return cb(null, true);
			readCounter(date, function(err2, counter) {
				cb(err2, billNo <= counter);
			});
		});
	}

	function openRows(cb) {
		TagBillItem.find({ order: 'LineNo ASC' }, cb);
	}

	function emptyBill(date, cb) {
		maxBillNo(date, function(err, max) {
			if (err) return cb(err);
			cb(null, { BillDate: dateKey(date), BillNo: max + 1, items: [] });
		});
	}

	function loadCurrent(date, cb) {
		openRows(function(err, rows) {
			if (err) return cb(err);
			if (rows.length) {
				return cb(null, {
					BillDate: dateKey(rows[0].BillDate),
					BillNo: rows[0].BillNo,
					items: rows.map(toClientItem)
				});
			}
			emptyBill(date, cb);
		});
	}

	/* ---------- remote methods ---------- */

	// runs fn(cb) only for Admin / Biller
	function withRole(req, cb, fn) {
		checkTagBillRole(TagBillItem.app, req, function(err) {
			if (err) return cb(err);
			fn(cb);
		});
	}

	TagBillItem.currentBill = function(date, req, cb) {
		withRole(req, cb, function(cb) {
			loadCurrent(toBillDate(date) || today(), cb);
		});
	};

	TagBillItem.saveBill = function(data, req, cb) {
		withRole(req, cb, function(cb) {
			saveBill(data, req, cb);
		});
	};

	TagBillItem.clearBill = function(data, req, cb) {
		withRole(req, cb, function(cb) {
			clearBill(data, req, cb);
		});
	};

	// Number the open bill gets: same number while the date is unchanged, the next number of the new date otherwise
	function resolveNumber(data, billDate, rows, cb) {
		var held = { BillDate: dateKey(toBillDate(data.BillNoDate) || billDate), BillNo: Number(data.BillNo) };
		if (rows.length) {
			var open = { BillDate: dateKey(rows[0].BillDate), BillNo: rows[0].BillNo };
			// another session cleared this bill or opened another one
			if (held.BillDate !== open.BillDate || held.BillNo !== open.BillNo) {
				return cb(staleError(open));
			}
			if (open.BillDate === dateKey(billDate)) {
				return cb(null, open.BillNo);
			}
			return maxBillNo(billDate, function(err, max) {
				cb(err, max + 1);
			});
		}
		// no open bill: the held number must not belong to a bill that was already cleared
		isUsed(toBillDate(held.BillDate), held.BillNo, function(err, used) {
			if (err) return cb(err);
			if (used) {
				return cb(staleError(held));
			}
			maxBillNo(billDate, function(err2, max) {
				cb(err2, max + 1);
			});
		});
	}

	function saveBill(data, req, cb) {
		data = data || {};
		var billDate = toBillDate(data.BillDate);
		if (!billDate) {
			return cb(httpError(400, 'Invalid bill date'));
		}
		var items = Array.isArray(data.items) ? data.items : [];
		var user = userOf(req);
		var now = new Date();

		openRows(function(err, rows) {
			if (err) return cb(err);
			resolveNumber(data, billDate, rows, function(errN, billNo) {
				if (errN) return cb(errN);

				var ids = items.map(function(it) { return it.Material; }).filter(Boolean);
				var Product = TagBillItem.app.models.Product;
				Product.find({ where: { id: { inq: ids } }, fields: { id: true, ProductCode: true, ProductName: true } }, function(err2, products) {
					if (err2) return cb(err2);
					var byId = {};
					products.forEach(function(p) { byId[String(p.id)] = p; });

					var records = [];
					for (var i = 0; i < items.length; i++) {
						var it = items[i] || {};
						var prod = it.Material ? byId[String(it.Material)] : null;
						if (it.Material && !prod) {
							return cb(httpError(400, 'Line ' + (i + 1) + ': material not found'));
						}
						var gross = round(it.GrossWt, 3);
						var less = round(it.LessWt, 3);
						var huid = toHuid(it.HUID);
						records.push({
							BillDate: billDate,
							BillNo: billNo,
							LineNo: i + 1,
							Material: prod ? String(prod.id) : '',
							ItemCode: prod ? prod.ProductCode : '',
							ItemName: prod ? prod.ProductName : '',
							Remark: String(it.Remark || '').slice(0, 60),
							Stamp: STAMPS.indexOf(it.Stamp) >= 0 ? it.Stamp : '22K',
							GrossWt: gross,
							LessWt: less,
							NetWt: round(gross - less, 3),
							Others: huid ? 0 : round(it.Others, 2),
							HUID: huid,
							CreatedOn: now,
							CreatedBy: user,
							ChangedOn: now,
							ChangedBy: user
						});
					}

					TagBillItem.destroyAll({}, function(err3) {
						if (err3) return cb(err3);
						if (!records.length) {
							return cb(null, { BillDate: dateKey(billDate), BillNo: billNo, items: [] });
						}
						TagBillItem.create(records, function(err4, created) {
							if (err4) return cb(err4);
							cb(null, {
								BillDate: dateKey(billDate),
								BillNo: billNo,
								items: created.map(toClientItem)
							});
						});
					});
				});
			});
		});
	}

	function clearBill(data, req, cb) {
		data = data || {};
		var History = TagBillItem.app.models.TagBillHistory;
		var user = userOf(req);
		var nextDate = toBillDate(data.NextDate) || today();

		openRows(function(err, rows) {
			if (err) return cb(err);
			if (!rows.length) {
				return emptyBill(nextDate, cb);
			}
			var open = { BillDate: dateKey(rows[0].BillDate), BillNo: rows[0].BillNo };
			if (data.BillNo !== undefined &&
				(Number(data.BillNo) !== open.BillNo || dateKey(toBillDate(data.BillNoDate) || rows[0].BillDate) !== open.BillDate)) {
				return cb(staleError(open));
			}
			var now = new Date();
			// only lines with an item are tags and go to the old bills; draft lines without an item are dropped
			var old = rows.filter(function(r) { return !!r.Material; }).map(function(r, i) {
				var rec = r.toJSON();
				delete rec.id;
				rec.LineNo = i + 1;
				rec.ClearedOn = now;
				rec.ClearedBy = user;
				return rec;
			});
			var removeOpen = function() {
				TagBillItem.destroyAll({ id: { inq: rows.map(function(r) { return r.id; }) } }, function(err3) {
					if (err3) return cb(err3);
					emptyBill(nextDate, cb);
				});
			};
			if (!old.length) {
				// nothing to keep: the bill number is not used up
				return removeOpen();
			}
			History.create(old, function(err2) {
				if (err2) return cb(err2);
				raiseCounter(rows[0].BillDate, open.BillNo, function(errC) {
					if (errC) return cb(errC);
					removeOpen();
				});
			});
		});
	}

	TagBillItem.remoteMethod('currentBill', {
		description: 'Open tag bill with its lines (empty bill with the next bill number of that date if none is open)',
		accepts: [
			{ arg: 'date', type: 'string', http: { source: 'query' } },
			{ arg: 'req', type: 'object', http: { source: 'req' } }
		],
		http: { path: '/currentBill', verb: 'get' },
		returns: { arg: 'data', type: 'object', root: true }
	});

	TagBillItem.remoteMethod('saveBill', {
		description: 'Replace the lines of the open tag bill',
		accepts: [
			{ arg: 'data', type: 'object', http: { source: 'body' } },
			{ arg: 'req', type: 'object', http: { source: 'req' } }
		],
		http: { path: '/saveBill', verb: 'post' },
		returns: { arg: 'data', type: 'object', root: true }
	});

	TagBillItem.remoteMethod('clearBill', {
		description: 'Move the open tag bill to TagBillHistory and open the next bill number',
		accepts: [
			{ arg: 'data', type: 'object', http: { source: 'body' } },
			{ arg: 'req', type: 'object', http: { source: 'req' } }
		],
		http: { path: '/clearBill', verb: 'post' },
		returns: { arg: 'data', type: 'object', root: true }
	});
};
