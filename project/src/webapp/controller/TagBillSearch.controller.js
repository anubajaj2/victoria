/**
 * Old Tag Bills: search the lines moved to TagBillHistory by Clear on the Tag Printing screen
 * (by date range, bill number and item code / name), print the tags of selected lines again
 * and delete selected lines.
 * Service: common/models/TagBillHistory.js (search, deleteEntries).
 */
sap.ui.define([
	"victoria/controller/BaseController",
	"sap/ui/model/json/JSONModel",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/core/format/DateFormat",
	"victoria/utils/TagPrinter"
], function(BaseController, JSONModel, MessageBox, MessageToast, DateFormat, TagPrinter) {
	"use strict";

	var oKeyFormat = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });
	var oShowFormat = DateFormat.getDateInstance({ pattern: "dd.MM.yyyy" });
	var oDateTimeFormat = DateFormat.getDateTimeInstance({ pattern: "dd.MM.yyyy HH:mm" });

	function round(value, decimals) {
		var num = Number(value);
		if (!isFinite(num)) {
			return 0;
		}
		var factor = Math.pow(10, decimals);
		return Math.round((num + (num >= 0 ? Number.EPSILON : -Number.EPSILON)) * factor) / factor;
	}

	return BaseController.extend("victoria.controller.TagBillSearch", {

		onInit: function() {
			// BaseController.onInit is not called: it loads master data this screen does not need
			this.oModel = new JSONModel({ results: [], title: "", totalsText: "", selectedCount: 0, selectedText: "" });
			this.oModel.setSizeLimit(5000);
			this.getView().setModel(this.oModel, "oldBills");
			this.getRouter().getRoute("TagBillSearch").attachMatched(this._onRouteMatched, this);
		},

		_onRouteMatched: function() {
			this.getOwnerComponent().hideMasterForBiller();
			var oLocal = this.getModel("local");
			var appUsers = oLocal.getProperty("/AppUsers") || {};
			var user = appUsers[oLocal.getProperty("/CurrentUser")];
			if (user) {
				this.byId("idTagSearchUser").setText("Hey " + user.UserName);
			}
			this.onSearch();
		},

		onBackToTagPrint: function() {
			this.getRouter().navTo("TagPrint");
		},

		/* formatters */
		fmt3: function(v) {
			return round(v, 3).toFixed(3);
		},

		fmtAmount: function(v) {
			var num = round(v, 2);
			return num % 1 === 0 ? String(num) : num.toFixed(2);
		},

		// S/Others column: the HUID when one was entered, otherwise the amount
		fmtOthers: function(amount, huid) {
			if (huid) {
				return huid === true ? "HUID" : huid; // HUID or HUID#number
			}
			return amount ? this.fmtAmount(amount) : "";
		},

		fmtDate: function(key) {
			if (!key) {
				return "";
			}
			var d = oKeyFormat.parse(String(key).slice(0, 10));
			return d ? oShowFormat.format(d) : key;
		},

		fmtDateTime: function(v) {
			return v ? oDateTimeFormat.format(new Date(v)) : "";
		},

		/* search */
		onDateChange: function(oEvent) {
			if (oEvent.getParameter("valid")) {
				this.onSearch();
			}
		},

		onReset: function() {
			this.byId("idTBSDate").setValue("");
			this.byId("idTBSBillNo").setValue("");
			this.byId("idTBSItem").setValue("");
			this.onSearch();
		},

		_query: function() {
			var oRange = this.byId("idTBSDate");
			var from = oRange.getDateValue();
			var to = oRange.getSecondDateValue() || from;
			var query = {};
			if (from) {
				query.dateFrom = oKeyFormat.format(from);
				query.dateTo = oKeyFormat.format(to);
			}
			var billNo = this.byId("idTBSBillNo").getValue().trim();
			if (billNo) {
				query.billNo = billNo;
			}
			var item = this.byId("idTBSItem").getValue().trim();
			if (item) {
				query.item = item;
			}
			return query;
		},

		_ajax: function(method, path, body) {
			var token = this.getOwnerComponent().getModel().getHeaders().Authorization;
			return new Promise(function(resolve, reject) {
				jQuery.ajax({
					url: "/api/TagBillHistories/" + path,
					type: method,
					contentType: "application/json",
					dataType: "json",
					data: method === "GET" ? body : JSON.stringify(body),
					headers: { Authorization: token }
				}).done(resolve).fail(reject);
			});
		},

		onSearch: function() {
			var that = this;
			var oTable = this.byId("idTBSTable");
			oTable.removeSelections(true);
			this._updateSelection();
			oTable.setBusy(true);
			this._ajax("GET", "search", this._query()).then(function(res) {
				oTable.setBusy(false);
				that._setResults(res.results || [], res.truncated);
			}).catch(function(err) {
				oTable.setBusy(false);
				that._showError(err);
			});
		},

		_setResults: function(rows, truncated) {
			var bills = {};
			var gross = 0, less = 0, others = 0;
			rows.forEach(function(r) {
				bills[r.BillDate + "/" + r.BillNo] = true;
				gross += r.GrossWt || 0;
				less += r.LessWt || 0;
				others += r.Others || 0;
			});
			var oBundle = this.getResourceBundle();
			this.oModel.setProperty("/results", rows);
			this.oModel.setProperty("/title", oBundle.getText("TagSearchTitle",
				[rows.length, Object.keys(bills).length]) + (truncated ? " " + oBundle.getText("TagSearchTruncated") : ""));
			this.oModel.setProperty("/totalsText", rows.length ?
				"Gr Wt " + this.fmt3(gross) + " · Less " + this.fmt3(less) + " · Net Wt " + this.fmt3(gross - less) +
				" · S/Others " + this.fmtAmount(others) : "");
		},

		onSelectionChange: function() {
			this._updateSelection();
		},

		_updateSelection: function() {
			var count = this.byId("idTBSTable").getSelectedContexts(true).length;
			this.oModel.setProperty("/selectedCount", count);
			this.oModel.setProperty("/selectedText", count ? this.getResourceBundle().getText("TagSelected", [count]) : "");
		},

		/* print again */
		// tags of the selected lines, in bill order (date, bill no, line), same layout as the Tag Printing screen
		onPrintSelected: function() {
			var aLines = this.byId("idTBSTable").getSelectedContexts(true).map(function(c) {
				return c.getObject();
			});
			if (!aLines.length) {
				return;
			}
			aLines.sort(function(a, b) {
				return String(a.BillDate).localeCompare(String(b.BillDate)) || (a.BillNo - b.BillNo) || (a.LineNo - b.LineNo);
			});
			TagPrinter.print(aLines.map(function(l) {
				return {
					ItemCode: l.ItemCode,
					ItemName: l.ItemName,
					Remark: l.Remark,
					Stamp: l.Stamp,
					GrossWt: l.GrossWt,
					LessWt: l.LessWt,
					Others: l.Others,
					HUID: l.HUID === true ? "HUID" : (l.HUID || "")
				};
			}));
		},

		/* delete */
		onDeleteSelected: function() {
			var that = this;
			var oBundle = this.getResourceBundle();
			var aCtx = this.byId("idTBSTable").getSelectedContexts(true);
			if (!aCtx.length) {
				return;
			}
			var ids = aCtx.map(function(c) { return c.getProperty("id"); });
			MessageBox.confirm(oBundle.getText("TagDeleteConfirm", [ids.length]), {
				title: oBundle.getText("TagDeleteSelected"),
				actions: [MessageBox.Action.DELETE, MessageBox.Action.CANCEL],
				emphasizedAction: MessageBox.Action.CANCEL,
				onClose: function(action) {
					if (action !== MessageBox.Action.DELETE) {
						return;
					}
					that.getView().setBusy(true);
					that._ajax("POST", "deleteEntries", { ids: ids }).then(function(res) {
						that.getView().setBusy(false);
						MessageToast.show(oBundle.getText("TagDeleted", [res.count]));
						that.onSearch();
					}).catch(function(err) {
						that.getView().setBusy(false);
						that._showError(err);
					});
				}
			});
		},

		_showError: function(err) {
			var msg = "Request failed";
			if (err && err.responseJSON && err.responseJSON.error && err.responseJSON.error.message) {
				msg = err.responseJSON.error.message;
			}
			if (err && err.status === 401) {
				msg = "Session expired, please login again";
			}
			MessageBox.error(msg);
		}
	});
});
