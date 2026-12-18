package com.duff.clockrobohub;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.ScanResult;
import android.net.wifi.WifiConfiguration;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.net.wifi.WifiNetworkSpecifier;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

@CapacitorPlugin(
    name = "WifiNative",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        )
    }
)
public class WifiNativePlugin extends Plugin {
    private ConnectivityManager.NetworkCallback activeNetworkCallback;
    private BroadcastReceiver activeScanReceiver;

    private WifiManager getWifiManager() {
        return (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
    }

    private ConnectivityManager getConnectivityManager() {
        return (ConnectivityManager) getContext().getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
    }

    private boolean isLocationEnabled() {
        LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return lm.isLocationEnabled();
        }
        return lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
            || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
    }

    private String formatIp(int ipInt) {
        if (ipInt == 0) return null;
        return String.format(
            Locale.US,
            "%d.%d.%d.%d",
            (ipInt & 0xff),
            (ipInt >> 8) & 0xff,
            (ipInt >> 16) & 0xff,
            (ipInt >> 24) & 0xff
        );
    }

    private String cleanSsid(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.startsWith("\"") && s.endsWith("\"") && s.length() >= 2) {
            s = s.substring(1, s.length() - 1);
        }
        if (s.isEmpty() || "<unknown ssid>".equalsIgnoreCase(s)) return null;
        return s;
    }

    @PluginMethod
    public void scan(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationPermsCallback");
            return;
        }
        performScan(call);
    }

    @PermissionCallback
    private void locationPermsCallback(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) {
            performScan(call);
        } else {
            call.reject("Location permission is required by Android to scan nearby Wi-Fi networks.");
        }
    }

    @SuppressWarnings("MissingPermission")
    private void performScan(PluginCall call) {
        WifiManager wm = getWifiManager();
        if (wm == null) {
            call.reject("Wi-Fi hardware is not available on this device.");
            return;
        }

        if (!wm.isWifiEnabled()) {
            JSObject disabledRes = new JSObject();
            disabledRes.put("ok", true);
            disabledRes.put("wifiEnabled", false);
            disabledRes.put("connectedSsid", null);
            disabledRes.put("networks", new JSArray());
            call.resolve(disabledRes);
            return;
        }

        unregisterScanReceiver();

        final Handler handler = new Handler(Looper.getMainLooper());
        final boolean[] completed = new boolean[] { false };

        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (completed[0]) return;
                completed[0] = true;
                unregisterScanReceiver();
                resolveScanResults(call, wm);
            }
        };
        activeScanReceiver = receiver;

        IntentFilter filter = new IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getContext().registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(receiver, filter);
        }

        boolean started = false;
        try {
            started = wm.startScan();
        } catch (Exception ignored) {
            started = false;
        }

        // Timeout fallback (Android throttles startScan to 4x per 2 mins; returns latest cached scan)
        handler.postDelayed(() -> {
            if (completed[0]) return;
            completed[0] = true;
            unregisterScanReceiver();
            resolveScanResults(call, wm);
        }, started ? 2800 : 300);
    }

    private void unregisterScanReceiver() {
        if (activeScanReceiver != null) {
            try {
                getContext().unregisterReceiver(activeScanReceiver);
            } catch (Exception ignored) {}
            activeScanReceiver = null;
        }
    }

    @SuppressWarnings("MissingPermission")
    private void resolveScanResults(PluginCall call, WifiManager wm) {
        WifiInfo info = wm.getConnectionInfo();
        String connectedSsid = info != null ? cleanSsid(info.getSSID()) : null;
        String ipAddress = info != null ? formatIp(info.getIpAddress()) : null;
        int connectedSignal = 0;
        if (info != null && info.getRssi() != -127) {
            connectedSignal = WifiManager.calculateSignalLevel(info.getRssi(), 100);
        }

        List<ScanResult> rawResults = wm.getScanResults();
        Map<String, JSObject> bySsid = new LinkedHashMap<>();

        if (rawResults != null) {
            for (ScanResult sr : rawResults) {
                if (sr == null || sr.SSID == null) continue;
                String ssid = sr.SSID.trim();
                if (ssid.isEmpty()) continue;

                int pct = Math.max(5, Math.min(100, WifiManager.calculateSignalLevel(sr.level, 100)));
                int bars = pct >= 70 ? 3 : pct >= 40 ? 2 : 1;
                String caps = sr.capabilities != null ? sr.capabilities.toUpperCase(Locale.US) : "";
                boolean secured = caps.contains("WPA") || caps.contains("WEP") || caps.contains("SAE") || caps.contains("EAP");
                String auth = caps.contains("SAE") ? "WPA3" : caps.contains("WPA2") ? "WPA2" : caps.contains("WPA") ? "WPA" : caps.contains("WEP") ? "WEP" : "Open";

                JSObject existing = bySsid.get(ssid);
                if (existing == null || pct > existing.optInt("signalPct", 0)) {
                    JSObject item = new JSObject();
                    item.put("ssid", ssid);
                    item.put("auth", auth);
                    item.put("secured", secured);
                    item.put("signalPct", pct);
                    item.put("signal", bars);
                    item.put("saved", false);
                    bySsid.put(ssid, item);
                }
            }
        }

        List<JSObject> sorted = new ArrayList<>(bySsid.values());
        Collections.sort(sorted, (a, b) -> Integer.compare(b.optInt("signalPct", 0), a.optInt("signalPct", 0)));

        JSArray networksArr = new JSArray();
        for (JSObject item : sorted) {
            networksArr.put(item);
        }

        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("wifiEnabled", wm.isWifiEnabled());
        res.put("connectedSsid", connectedSsid);
        res.put("connectedSignal", connectedSignal);
        res.put("ipAddress", ipAddress);
        res.put("networks", networksArr);
        if (sorted.isEmpty() && !isLocationEnabled()) {
            res.put("warning", "Turn on device Location (GPS) so Android can list nearby Wi-Fi hotspots.");
        }
        call.resolve(res);
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String ssid = call.getString("ssid", "").trim();
        String password = call.getString("password", "");
        boolean secured = Boolean.TRUE.equals(call.getBoolean("secured", true));

        if (ssid.isEmpty()) {
            call.reject("Missing Wi-Fi SSID.");
            return;
        }

        WifiManager wm = getWifiManager();
        if (wm == null || !wm.isWifiEnabled()) {
            call.reject("Turn on Wi-Fi on your phone first.");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            WifiNetworkSpecifier.Builder specBuilder = new WifiNetworkSpecifier.Builder().setSsid(ssid);
            if (secured && password != null && !password.isEmpty()) {
                specBuilder.setWpa2Passphrase(password);
            }

            NetworkRequest request = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .setNetworkSpecifier(specBuilder.build())
                .build();

            ConnectivityManager cm = getConnectivityManager();
            if (cm == null) {
                call.reject("ConnectivityManager unavailable.");
                return;
            }

            releaseNetworkCallback(cm);

            final boolean[] settled = new boolean[] { false };
            ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    cm.bindProcessToNetwork(network);
                    if (settled[0]) return;
                    settled[0] = true;
                    WifiInfo info = wm.getConnectionInfo();
                    String ip = info != null ? formatIp(info.getIpAddress()) : null;
                    JSObject res = new JSObject();
                    res.put("ok", true);
                    res.put("connectedSsid", ssid);
                    res.put("ipAddress", ip);
                    call.resolve(res);
                }

                @Override
                public void onUnavailable() {
                    if (settled[0]) return;
                    settled[0] = true;
                    call.reject("Could not connect to " + ssid + ". Check password or move closer.");
                }
            };

            activeNetworkCallback = cb;
            cm.requestNetwork(request, cb, 20000);
            return;
        }

        // Legacy Android 9 and below
        try {
            WifiConfiguration conf = new WifiConfiguration();
            conf.SSID = "\"" + ssid + "\"";
            if (!secured || password == null || password.isEmpty()) {
                conf.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE);
            } else {
                conf.preSharedKey = "\"" + password + "\"";
            }
            int netId = wm.addNetwork(conf);
            if (netId == -1) {
                call.reject("Failed to configure Wi-Fi network.");
                return;
            }
            wm.disconnect();
            wm.enableNetwork(netId, true);
            wm.reconnect();

            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("connectedSsid", ssid);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject(ex.getMessage());
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        ConnectivityManager cm = getConnectivityManager();
        if (cm != null) {
            releaseNetworkCallback(cm);
        }
        WifiManager wm = getWifiManager();
        if (wm != null && Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            wm.disconnect();
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_WIFI_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve(new JSObject().put("ok", true));
    }

    private void releaseNetworkCallback(ConnectivityManager cm) {
        try {
            cm.bindProcessToNetwork(null);
            if (activeNetworkCallback != null) {
                cm.unregisterNetworkCallback(activeNetworkCallback);
                activeNetworkCallback = null;
            }
        } catch (Exception ignored) {}
    }

    @Override
    protected void handleOnDestroy() {
        unregisterScanReceiver();
        ConnectivityManager cm = getConnectivityManager();
        if (cm != null) {
            releaseNetworkCallback(cm);
        }
        super.handleOnDestroy();
    }
}
