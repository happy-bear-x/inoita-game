package io.github.sunflower9264.inoita;

import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 诊断上报：页面和更新流程共用同一条 HTTP 通道。 */
final class Diagnostics {

    private static final String TAG = "InotiaDiagnostics";
    private static final int MAX_BODY_BYTES = 64 * 1024;
    private static final int CONNECT_TIMEOUT_MS = 8000;
    private static final int READ_TIMEOUT_MS = 8000;
    private static final ExecutorService REPORTER = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "diagnostics-report");
        thread.setDaemon(true);
        return thread;
    });

    private Diagnostics() {}

    /** 返回服务端 HTTP 状态码；0 表示网络或连接失败。 */
    static int post(String body) {
        byte[] bytes = body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
        if (bytes.length == 0) return 400;
        if (bytes.length > MAX_BODY_BYTES) return 413;
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(BuildConfig.DIAGNOSTICS_URL).openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(bytes);
            }
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) {
                Log.w(TAG, "diagnostics report returned HTTP " + code);
            }
            return code;
        } catch (Exception error) {
            Log.w(TAG, "diagnostics report failed: " + error.getClass().getSimpleName());
            return 0;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    static void report(String kind, String... keyValues) {
        try {
            JSONObject details = new JSONObject();
            for (int index = 0; index + 1 < keyValues.length; index += 2) {
                details.put(keyValues[index], keyValues[index + 1]);
            }
            JSONObject entry = new JSONObject();
            entry.put("id", UUID.randomUUID().toString());
            entry.put("kind", kind);
            entry.put("time", Instant.now().toString());
            entry.put("page", "/update");
            entry.put("details", details);
            JSONObject root = new JSONObject();
            root.put("version", 1);
            root.put("entries", new JSONArray().put(entry));
            REPORTER.execute(() -> post(root.toString()));
        } catch (Exception error) {
            Log.w("InotiaUpdate", "更新事件上报失败: " + error.getMessage());
        }
    }
}
