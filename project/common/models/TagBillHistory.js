'use strict';

var checkTagBillRole = require('../../server/lib/tag-bill-auth');

/**
 * Old tag bills. Lines are written here only by TagBillItem.clearBill.
 *
 *   GET  /api/TagBillHistories/search?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD&billNo=5&item=ring,chain
 *        -> { results: [...], truncated }   (item: code or name contains, the word HUID finds HUID lines; comma separated = any of them)
 *   POST /api/TagBillHistories/deleteEntries { ids: [...] } -> { count }
 */
module.exports = function(TagBillHistory) {

	var MAX_RESULTS = 2000;

	function httpError(status, message) {
		var err = new Error(message);
		err.statusCode = status;
		return err;
	}

	function toDate(value) {
		var str = String(value || '').slice(0, 10);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
			return null;
		}
		var date = new Date(str + 'T00:00:00.000Z');
		return isNaN(date.getTime()) ? null : date;
	}

	function escapeRegex(text) {
		return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	TagBillHistory.search = function(dateFrom, dateTo, billNo, item, req, cb) {
		checkTagBillRole(TagBillHistory.app, req, function(err) {
			if (err) return cb(err);

			var and = [];
			var from = toDate(dateFrom);
			var to = toDate(dateTo) || from;
			if (dateFrom && !from) {
				return cb(httpError(400, 'Invalid from date'));
			}
			if (from) {
				and.push({ BillDate: { gte: from } });
				and.push({ BillDate: { lte: to } });
			}
			if (billNo !== undefined && billNo !== null && String(billNo).trim() !== '') {
				var no = parseInt(billNo, 10);
				if (!isFinite(no)) {
					return cb(httpError(400, 'Invalid bill number'));
				}
				and.push({ BillNo: no });
			}
			var terms = String(item || '').split(',').map(function(t) { return t.trim(); }).filter(Boolean);
			if (terms.length) {
				var or = [];
				terms.forEach(function(t) {
					var re = new RegExp(escapeRegex(t), 'i');
					or.push({ ItemName: re });
					or.push({ ItemCode: re });
					or.push({ HUID: re });             // HUID / HUID#1234 as text
					if (/^huid$/i.test(t)) {
						or.push({ HUID: true });       // older lines stored HUID as true
					}
				});
				and.push({ or: or });
			}

			TagBillHistory.find({
				where: and.length ? { and: and } : {},
				order: ['BillDate DESC', 'BillNo DESC', 'LineNo ASC'],
				limit: MAX_RESULTS + 1
			}, function(err2, rows) {
				if (err2) return cb(err2);
				cb(null, {
					results: rows.slice(0, MAX_RESULTS).map(function(r) {
						var rec = r.toJSON();
						rec.id = String(r.id);
						rec.BillDate = r.BillDate ? new Date(r.BillDate).toISOString().slice(0, 10) : null;
						return rec;
					}),
					truncated: rows.length > MAX_RESULTS
				});
			});
		});
	};

	TagBillHistory.deleteEntries = function(data, req, cb) {
		checkTagBillRole(TagBillHistory.app, req, function(err) {
			if (err) return cb(err);
			var ids = data && Array.isArray(data.ids) ? data.ids.filter(Boolean).map(String) : [];
			if (!ids.length) {
				return cb(httpError(400, 'No entries selected'));
			}
			TagBillHistory.destroyAll({ id: { inq: ids } }, function(err2, info) {
				if (err2) return cb(err2);
				cb(null, { count: info && info.count !== undefined ? info.count : ids.length });
			});
		});
	};

	TagBillHistory.remoteMethod('search', {
		description: 'Search old tag bill lines by date range, bill number and item code/name',
		accepts: [
			{ arg: 'dateFrom', type: 'string', http: { source: 'query' } },
			{ arg: 'dateTo', type: 'string', http: { source: 'query' } },
			{ arg: 'billNo', type: 'string', http: { source: 'query' } },
			{ arg: 'item', type: 'string', http: { source: 'query' } },
			{ arg: 'req', type: 'object', http: { source: 'req' } }
		],
		http: { path: '/search', verb: 'get' },
		returns: { arg: 'data', type: 'object', root: true }
	});

	TagBillHistory.remoteMethod('deleteEntries', {
		description: 'Delete the selected old tag bill lines',
		accepts: [
			{ arg: 'data', type: 'object', http: { source: 'body' } },
			{ arg: 'req', type: 'object', http: { source: 'req' } }
		],
		http: { path: '/deleteEntries', verb: 'post' },
		returns: { arg: 'data', type: 'object', root: true }
	});
};
