@file:Suppress("DEPRECATION")

package com.petfeeder.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

class MainActivity : Activity() {

    private enum class Phase { IDLE, CONNECTING, DISCOVERING, READY }

    private class Dev(var name: String, var rssi: Int)

    private lateinit var webView: WebView
    private val main = Handler(Looper.getMainLooper())
    private val writer: ExecutorService = Executors.newSingleThreadExecutor()
    private val writeSem = Semaphore(0)

    // scanning
    private var scanner: BluetoothLeScanner? = null
    private var scanning = false
    private val found = LinkedHashMap<String, Dev>()
    private val knownNames = HashMap<String, String>()
    private var lastScanEmit = 0L
    private val scanStopRun = Runnable { stopScan(true) }

    // connection
    @Volatile private var gatt: BluetoothGatt? = null
    @Volatile private var epoch = 0
    @Volatile private var phase = Phase.IDLE
    private var wantAddr: String? = null
    private var wantName = ""
    private var userStop = true
    private var reconnecting = false
    private var attempt = 0
    private var maxTries = 3
    @Volatile private var writeChar: BluetoothGattCharacteristic? = null
    @Volatile private var noResp = false
    private var resumeAfterBt = false
    private var timeoutRun: Runnable? = null

    private var pendingAction: (() -> Unit)? = null

    private val cccd: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    private val btReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != BluetoothAdapter.ACTION_STATE_CHANGED) return
            when (intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1)) {
                BluetoothAdapter.STATE_OFF -> {
                    val wasWanted = !userStop && wantAddr != null
                    stopScan(false)
                    epoch++
                    removeTimeout()
                    closeGatt()
                    phase = Phase.IDLE
                    resumeAfterBt = wasWanted
                    userStop = true
                    emit("onBt", "0")
                    emit("onState", "disconnected", "bt-off")
                }
                BluetoothAdapter.STATE_ON -> {
                    emit("onBt", "1")
                    val a = wantAddr
                    if (resumeAfterBt && a != null) {
                        resumeAfterBt = false
                        main.postDelayed({ startConnect(a, wantName) }, 1200)
                    }
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        webView.setBackgroundColor(Color.WHITE)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.textZoom = 100
        webView.settings.setSupportZoom(false)
        webView.overScrollMode = WebView.OVER_SCROLL_NEVER
        webView.webViewClient = WebViewClient()
        webView.addJavascriptInterface(Bridge(), "Android")
        setContentView(webView)
        registerReceiver(btReceiver, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED))
        webView.loadUrl("file:///android_asset/index.html")
    }

    override fun onDestroy() {
        destroyed = true
        try { unregisterReceiver(btReceiver) } catch (_: Exception) {}
        userStop = true
        epoch++
        removeTimeout()
        stopScan(false)
        closeGatt()
        writer.shutdownNow()
        webView.destroy()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        webView.evaluateJavascript("(window.__back&&window.__back())||false") { v ->
            if (v != "true") moveTaskToBack(true)
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 11) emit("onBt", if (adapter()?.isEnabled == true) "1" else "0")
    }

    // ---------- helpers ----------

    @Volatile private var destroyed = false

    private fun emit(fn: String, vararg args: String) {
        if (destroyed) return
        val a = args.joinToString(",") { JSONObject.quote(it) }
        val code = "window.__native&&window.__native.$fn&&window.__native.$fn($a)"
        runOnUiThread { webView.evaluateJavascript(code, null) }
    }

    private fun adapter(): BluetoothAdapter? {
        val m = getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        return m?.adapter
    }

    private fun scanPerms(): Array<String> =
        if (Build.VERSION.SDK_INT >= 31)
            arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        else
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)

    private fun connectPerms(): Array<String> =
        if (Build.VERSION.SDK_INT >= 31) arrayOf(Manifest.permission.BLUETOOTH_CONNECT) else arrayOf()

    private fun has(p: Array<String>): Boolean =
        p.all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun withPerms(p: Array<String>, action: () -> Unit) {
        if (has(p)) {
            action()
        } else {
            pendingAction = action
            requestPermissions(p, 7)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != 7) return
        val ok = grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }
        val act = pendingAction
        pendingAction = null
        emit("onPerm", if (ok) "1" else "0")
        if (ok) act?.invoke()
    }

    private fun locationOn(): Boolean {
        if (Build.VERSION.SDK_INT >= 31) return true
        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return true
        return if (Build.VERSION.SDK_INT >= 28) lm.isLocationEnabled
        else lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    }

    // ---------- scanning ----------

    private val scanCb = object : ScanCallback() {
        @SuppressLint("MissingPermission")
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            val addr = result.device.address ?: return
            var name = result.scanRecord?.deviceName ?: ""
            if (name.isEmpty()) {
                try { name = result.device.name ?: "" } catch (_: SecurityException) {}
            }
            if (name.isNotEmpty()) knownNames[addr] = name else name = knownNames[addr] ?: ""
            val d = found[addr]
            if (d == null) {
                found[addr] = Dev(name, result.rssi)
            } else {
                d.rssi = result.rssi
                if (name.isNotEmpty()) d.name = name
            }
            val now = System.currentTimeMillis()
            if (now - lastScanEmit > 350) {
                lastScanEmit = now
                emitDevices()
            }
        }

        override fun onScanFailed(errorCode: Int) {
            scanning = false
            emit("onScan", "0")
            emit("onError", "Scan failed (code $errorCode). Turn Bluetooth off and on, then try again.")
        }
    }

    private fun emitDevices() {
        val arr = JSONArray()
        found.entries.sortedByDescending { it.value.rssi }.forEach { e ->
            val o = JSONObject()
            o.put("address", e.key)
            o.put("name", e.value.name)
            o.put("rssi", e.value.rssi)
            arr.put(o)
        }
        emit("onDevices", arr.toString())
    }

    @SuppressLint("MissingPermission")
    private fun doScan() {
        val a = adapter()
        if (a == null || !a.isEnabled) {
            emit("onBt", "0")
            return
        }
        if (!locationOn()) {
            emit("onNeed", "location")
            return
        }
        val sc = a.bluetoothLeScanner
        if (sc == null) {
            emit("onError", "Bluetooth LE scanner is not available. Turn Bluetooth off and on.")
            return
        }
        stopScan(false)
        found.clear()
        try {
            a.bondedDevices?.forEach { b ->
                val bn = b.name ?: ""
                if (bn.isNotEmpty()) knownNames[b.address] = bn
            }
        } catch (_: SecurityException) {}
        scanner = sc
        try {
            val s = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
            sc.startScan(null, s, scanCb)
            scanning = true
            emit("onScan", "1")
            emitDevices()
            main.postDelayed(scanStopRun, 6000)
        } catch (e: Exception) {
            scanning = false
            emit("onScan", "0")
            emit("onError", "Scan failed: ${e.message}")
        }
    }

    @SuppressLint("MissingPermission")
    private fun stopScan(notify: Boolean) {
        main.removeCallbacks(scanStopRun)
        if (scanning) {
            try { scanner?.stopScan(scanCb) } catch (_: Exception) {}
            scanning = false
            if (notify) {
                emitDevices()
                emit("onScan", "0")
            }
        }
    }

    // ---------- connection state machine ----------

    private fun removeTimeout() {
        timeoutRun?.let { main.removeCallbacks(it) }
        timeoutRun = null
    }

    @SuppressLint("MissingPermission")
    private fun closeGatt() {
        val g = gatt
        gatt = null
        writeChar = null
        if (g != null) {
            try { g.disconnect() } catch (_: Exception) {}
            try { g.close() } catch (_: Exception) {}
        }
    }

    private fun startConnect(addr: String, name: String) {
        stopScan(false)
        userStop = false
        wantAddr = addr
        wantName = name
        reconnecting = false
        attempt = 0
        maxTries = 3
        epoch++
        nextAttempt()
    }

    @SuppressLint("MissingPermission")
    private fun nextAttempt() {
        if (userStop) return
        val addr = wantAddr ?: return
        attempt++
        epoch++
        val my = epoch
        phase = Phase.CONNECTING
        emit("onState", if (reconnecting) "reconnecting" else "connecting", "$attempt/$maxTries")
        removeTimeout()
        closeGatt()
        val a = adapter()
        if (a == null || !a.isEnabled) {
            giveUp("Bluetooth is off")
            return
        }
        try {
            val dev = a.getRemoteDevice(addr)
            gatt = if (Build.VERSION.SDK_INT >= 23)
                dev.connectGatt(this, false, GattCb(my), BluetoothDevice.TRANSPORT_LE)
            else
                dev.connectGatt(this, false, GattCb(my))
        } catch (e: Exception) {
            failAttempt(my, e.message ?: "connect error")
            return
        }
        val r = Runnable { failAttempt(my, "no response from the module (15 s)") }
        timeoutRun = r
        main.postDelayed(r, 15000)
    }

    private fun failAttempt(my: Int, reason: String) {
        if (my != epoch) return
        removeTimeout()
        closeGatt()
        phase = Phase.IDLE
        // bump the epoch so a late callback of the gatt we just closed is ignored
        epoch++
        val next = epoch
        if (userStop) return
        if (attempt < maxTries) {
            val delay = if (reconnecting) 3000L else 1500L
            main.postDelayed({ if (next == epoch && !userStop) nextAttempt() }, delay)
        } else {
            giveUp(reason)
        }
    }

    private fun giveUp(reason: String) {
        epoch++
        removeTimeout()
        closeGatt()
        phase = Phase.IDLE
        userStop = true
        emit("onState", "failed", if (reconnecting) "Auto reconnect gave up ($reason)" else reason)
    }

    private fun linkLost(my: Int) {
        if (my != epoch) return
        removeTimeout()
        closeGatt()
        phase = Phase.IDLE
        epoch++
        val next = epoch
        if (userStop) return
        reconnecting = true
        attempt = 0
        maxTries = 10
        emit("onState", "reconnecting", "0/10")
        main.postDelayed({ if (next == epoch && !userStop) nextAttempt() }, 3000)
    }

    private fun userDisconnect() {
        userStop = true
        epoch++
        removeTimeout()
        stopScan(false)
        closeGatt()
        phase = Phase.IDLE
        resumeAfterBt = false
        emit("onState", "disconnected", "user")
    }

    private fun markReady(my: Int) {
        if (my != epoch) return
        removeTimeout()
        phase = Phase.READY
        reconnecting = false
        emit("onState", "connected", wantName)
    }

    private fun pickWritable(g: BluetoothGatt): BluetoothGattCharacteristic? {
        var best: BluetoothGattCharacteristic? = null
        for (s in g.services) {
            for (c in s.characteristics) {
                val p = c.properties
                val w = (p and BluetoothGattCharacteristic.PROPERTY_WRITE) != 0 ||
                    (p and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0
                if (!w) continue
                if (best == null || c.uuid.toString().lowercase().contains("ffe1")) best = c
            }
        }
        return best
    }

    private fun pickNotify(g: BluetoothGatt, writeC: BluetoothGattCharacteristic): BluetoothGattCharacteristic? {
        fun canNotify(c: BluetoothGattCharacteristic) =
            (c.properties and (BluetoothGattCharacteristic.PROPERTY_NOTIFY or BluetoothGattCharacteristic.PROPERTY_INDICATE)) != 0
        if (canNotify(writeC)) return writeC
        var best: BluetoothGattCharacteristic? = null
        for (s in g.services) {
            for (c in s.characteristics) {
                if (!canNotify(c)) continue
                if (best == null || c.uuid.toString().lowercase().contains("ffe1")) best = c
            }
        }
        return best
    }

    private fun refreshCache(g: BluetoothGatt) {
        try {
            val m = g.javaClass.getMethod("refresh")
            m.invoke(g)
        } catch (_: Exception) {
        }
    }

    private inner class GattCb(private val my: Int) : BluetoothGattCallback() {

        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            main.post {
                if (my != epoch) return@post
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    phase = Phase.DISCOVERING
                    main.postDelayed({
                        if (my != epoch || gatt !== g) return@postDelayed
                        if (attempt > 1) refreshCache(g)
                        try {
                            if (!g.discoverServices()) failAttempt(my, "could not start service discovery")
                        } catch (e: Exception) {
                            failAttempt(my, e.message ?: "service discovery error")
                        }
                    }, 600)
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
                    if (phase == Phase.READY) linkLost(my) else failAttempt(my, "Bluetooth error $status")
                }
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            main.post {
                if (my != epoch) return@post
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    failAttempt(my, "service discovery failed ($status)")
                    return@post
                }
                val wc = pickWritable(g)
                if (wc == null) {
                    failAttempt(my, "this device has no writable Bluetooth characteristic")
                    return@post
                }
                writeChar = wc
                noResp = (wc.properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0
                val nc = pickNotify(g, wc)
                if (nc == null) {
                    markReady(my)
                    return@post
                }
                try {
                    g.setCharacteristicNotification(nc, true)
                    val d = nc.getDescriptor(cccd)
                    if (d == null) {
                        markReady(my)
                        return@post
                    }
                    val ind = (nc.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0
                    val v = if (ind) BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
                    else BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    val started = if (Build.VERSION.SDK_INT >= 33) {
                        g.writeDescriptor(d, v) == BluetoothStatusCodes.SUCCESS
                    } else {
                        d.value = v
                        g.writeDescriptor(d)
                    }
                    if (!started) failAttempt(my, "could not enable notifications")
                } catch (e: Exception) {
                    failAttempt(my, e.message ?: "notification setup error")
                }
            }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            main.post {
                if (my != epoch) return@post
                if (status == BluetoothGatt.GATT_SUCCESS) markReady(my)
                else failAttempt(my, "notification setup failed ($status)")
            }
        }

        override fun onCharacteristicWrite(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) {
            writeSem.release()
        }

        @Deprecated("Deprecated in Java")
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT >= 33) return
            val v = c.value ?: return
            if (my == epoch) emit("onData", String(v, Charsets.UTF_8))
        }

        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray) {
            if (my == epoch) emit("onData", String(value, Charsets.UTF_8))
        }
    }

    // ---------- writing ----------

    @SuppressLint("MissingPermission")
    private fun writeOne(g: BluetoothGatt, c: BluetoothGattCharacteristic, part: ByteArray): Boolean {
        writeSem.drainPermits()
        val type = if (noResp) BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        else BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
        var ok = false
        for (i in 0 until 20) {
            ok = try {
                if (Build.VERSION.SDK_INT >= 33) {
                    g.writeCharacteristic(c, part, type) == BluetoothStatusCodes.SUCCESS
                } else {
                    c.writeType = type
                    c.value = part
                    g.writeCharacteristic(c)
                }
            } catch (e: Exception) {
                false
            }
            if (ok) break
            Thread.sleep(30)
        }
        if (!ok) return false
        writeSem.tryAcquire(1500, TimeUnit.MILLISECONDS)
        return true
    }

    private fun enqueueWrite(text: String): Boolean {
        if (phase != Phase.READY) return false
        val g = gatt ?: return false
        val c = writeChar ?: return false
        val bytes = text.toByteArray(Charsets.UTF_8)
        val my = epoch
        try {
            writer.execute {
                var i = 0
                while (i < bytes.size) {
                    if (my != epoch) return@execute
                    val part = bytes.copyOfRange(i, minOf(i + 20, bytes.size))
                    if (!writeOne(g, c, part)) {
                        emit("onError", "Could not send data to the module")
                        return@execute
                    }
                    i += 20
                    try { Thread.sleep(60) } catch (_: InterruptedException) { return@execute }
                }
            }
        } catch (e: Exception) {
            return false
        }
        return true
    }

    // ---------- JS bridge ----------

    inner class Bridge {

        @JavascriptInterface
        fun getInfo(): String {
            val o = JSONObject()
            val a = adapter()
            o.put("btOn", try { a?.isEnabled == true } catch (e: Exception) { false })
            o.put("hasBle", packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE))
            o.put("scanPerm", has(scanPerms()))
            o.put("connectPerm", has(connectPerms()))
            o.put("locationOn", locationOn())
            o.put("sdk", Build.VERSION.SDK_INT)
            o.put("connected", phase == Phase.READY)
            o.put("name", wantName)
            o.put("address", wantAddr ?: "")
            return o.toString()
        }

        @JavascriptInterface
        fun requestPermissions() {
            main.post {
                val all = (scanPerms() + connectPerms()).distinct().toTypedArray()
                if (has(all)) emit("onPerm", "1") else withPerms(all) {}
            }
        }

        @JavascriptInterface
        fun enableBluetooth() {
            main.post {
                withPerms(connectPerms()) {
                    try {
                        startActivityForResult(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), 11)
                    } catch (e: Exception) {
                        emit("onError", "Could not open the Bluetooth switch: ${e.message}")
                    }
                }
            }
        }

        @JavascriptInterface
        fun openLocationSettings() {
            main.post {
                try { startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun openAppSettings() {
            main.post {
                try {
                    val i = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    i.data = Uri.fromParts("package", packageName, null)
                    startActivity(i)
                } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        @SuppressLint("MissingPermission")
        fun getPaired(): String {
            val arr = JSONArray()
            if (!has(connectPerms())) return arr.toString()
            try {
                val list = adapter()?.bondedDevices ?: emptySet()
                list.filter { it.type != BluetoothDevice.DEVICE_TYPE_CLASSIC }
                    .sortedBy { it.name ?: "" }
                    .forEach { b ->
                        val o = JSONObject()
                        o.put("address", b.address)
                        o.put("name", b.name ?: "")
                        arr.put(o)
                    }
            } catch (_: SecurityException) {}
            return arr.toString()
        }

        @JavascriptInterface
        fun openBluetoothSettings() {
            main.post {
                try { startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS)) } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun startScan() {
            main.post { withPerms(scanPerms()) { doScan() } }
        }

        @JavascriptInterface
        fun stopScan() {
            main.post { stopScan(true) }
        }

        @JavascriptInterface
        fun connect(address: String, name: String) {
            main.post {
                withPerms(connectPerms()) {
                    val a = adapter()
                    if (a == null || !a.isEnabled) {
                        emit("onBt", "0")
                        emit("onState", "failed", "Bluetooth is off")
                    } else {
                        startConnect(address, name)
                    }
                }
            }
        }

        @JavascriptInterface
        fun disconnect() {
            main.post { userDisconnect() }
        }

        @JavascriptInterface
        fun write(text: String): Boolean {
            return enqueueWrite(text)
        }

        @JavascriptInterface
        fun isConnected(): Boolean = phase == Phase.READY
    }
}
