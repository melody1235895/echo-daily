import os
from pathlib import Path

from fastapi.testclient import TestClient

# Force mock provider & isolated temp test DB before importing app
os.environ["AI_PROVIDER"] = "mock"
os.environ["DATABASE_URL"] = "sqlite:///./data/test_echo_daily.db"
os.environ["TEMP_AUDIO_DIR"] = "./data/test_tmp_audio"
os.environ["VOICEPRINT_DIR"] = "./data/test_voiceprints"

from app.main import app  # noqa: E402
from app.config import settings  # noqa: E402


def test_full_burn_after_reading_and_daily_report_flow():
    with TestClient(app) as client:
        # 1. Health check
        resp = client.get("/api/health")
        assert resp.status_code == 200
        assert resp.json()["provider"] == "mock"
        assert resp.json()["burn_after_reading"] is True

        # 2. Voiceprint enrollment
        vp_resp = client.post(
            "/api/voiceprint",
            files={"file": ("voiceprint.m4a", b"fake-voiceprint-audio-bytes", "audio/m4a")},
            data={"duration_sec": "18.5", "user_label": "我"},
        )
        assert vp_resp.status_code == 200
        assert vp_resp.json()["enrolled"] is True

        # 3. Upload audio chunk & verify burn-after-reading
        chunk_resp = client.post(
            "/api/audio/chunk",
            files={"file": ("chunk1.m4a", b"fake-conversation-audio-bytes" * 100, "audio/m4a")},
            data={"duration_sec": "125.0"},
        )
        assert chunk_resp.status_code == 200
        seg = chunk_resp.json()
        assert seg is not None
        assert seg["raw_audio_deleted"] is True
        assert seg["my_speaking_ratio"] > 0
        assert len(seg["todos"]) >= 1

        # Verify temp audio directory is completely empty (burn-after-reading)
        tmp_files = list(Path(settings.temp_audio_dir).glob("*"))
        assert len(tmp_files) == 0

        # 4. List segments & toggle todo
        segs_resp = client.get("/api/segments")
        assert segs_resp.status_code == 200
        assert len(segs_resp.json()) >= 1

        todo_id = seg["todos"][0]["id"]
        patch_resp = client.patch(f"/api/todos/{todo_id}", json={"completed": True})
        assert patch_resp.status_code == 200
        assert patch_resp.json()["completed"] is True

        # 5. Generate daily report
        report_resp = client.post("/api/reports/daily/generate")
        assert report_resp.status_code == 200
        report = report_resp.json()
        assert report["segment_count"] >= 1
        assert len(report["communication_strengths"]) >= 1
        assert len(report["mood_timeline"]) >= 1

        # 6. Privacy undo recent 5 minutes
        undo_resp = client.post("/api/privacy/undo-recent?minutes=5")
        assert undo_resp.status_code == 200
        assert undo_resp.json()["deleted_segments"] >= 1

        # 7. Translation (text + burn-after-reading voice)
        tr_text = client.post(
            "/api/translate/text",
            json={"text": "今天下午三点开会", "target_lang": "auto"},
        )
        assert tr_text.status_code == 200
        assert tr_text.json()["translated_text"]

        tr_audio = client.post(
            "/api/translate/audio",
            files={"file": ("voice_tr.m4a", b"fake-audio-bytes", "audio/mp4")},
            data={"target_lang": "en"},
        )
        assert tr_audio.status_code == 200
        assert list(Path(settings.temp_audio_dir).glob("*")) == []

        tr_list = client.get("/api/translations")
        assert tr_list.status_code == 200
        assert len(tr_list.json()) >= 2

        # 8. Sleep tracking lifecycle (start -> sound event -> end -> manual log)
        slp_start = client.post("/api/sleep/start")
        assert slp_start.status_code == 200
        slp_id = slp_start.json()["id"]
        assert slp_start.json()["status"] == "sleeping"

        slp_evt = client.post(
            f"/api/sleep/{slp_id}/event",
            json={"event_type": "鼾声", "peak_db": -28.5, "transcript": ""},
        )
        assert slp_evt.status_code == 200
        assert slp_evt.json()["snore_count"] == 1

        slp_end = client.post(
            f"/api/sleep/{slp_id}/end",
            json={"avg_ambient_db": -56.0},
        )
        assert slp_end.status_code == 200
        assert slp_end.json()["status"] == "completed"
        assert slp_end.json()["sleep_score"] >= 35

        slp_manual = client.post(
            "/api/sleep/manual",
            json={"duration_minutes": 450, "snore_count": 1, "note": "睡得不错"},
        )
        assert slp_manual.status_code == 200
        assert slp_manual.json()["sleep_score"] >= 80

        # 9. Personal Memory AI Chat
        chat_resp = client.post(
            "/api/chat/send",
            json={"message": "我今天聊了什么，有什么待办？", "days": 7},
        )
        assert chat_resp.status_code == 200
        turn = chat_resp.json()
        assert turn["user_message"]["role"] == "user"
        assert turn["assistant_message"]["role"] == "assistant"
        assert len(turn["assistant_message"]["content"]) > 0

        hist_resp = client.get("/api/chat/messages")
        assert hist_resp.status_code == 200
        assert len(hist_resp.json()) >= 2

        clear_resp = client.delete("/api/chat/messages")
        assert clear_resp.status_code == 200

        # 10. Bookkeeping (auto-extracted from chunk + quick text + summary + delete)
        exp_sum = client.get("/api/expenses/summary")
        assert exp_sum.status_code == 200
        assert exp_sum.json()["month_expense"] >= 18.0

        quick_exp = client.post(
            "/api/expenses/quick-text", json={"text": "午饭麻辣烫花了36块"}
        )
        assert quick_exp.status_code == 200
        assert len(quick_exp.json()) >= 1
        del_exp = client.delete(f"/api/expenses/{quick_exp.json()[0]['id']}")
        assert del_exp.status_code == 200

        # 11. People CRM (auto-extracted + manual create + merge)
        ppl_list = client.get("/api/people")
        assert ppl_list.status_code == 200
        assert any(p["name"] == "王总" for p in ppl_list.json())

        p2 = client.post(
            "/api/people",
            json={"name": "王明", "relation_role": "客户", "facts": ["喜欢乌龙茶"]},
        )
        assert p2.status_code == 200
        wang_zong = [p for p in ppl_list.json() if p["name"] == "王总"][0]
        merged = client.post(
            "/api/people/merge",
            json={"source_person_id": p2.json()["id"], "target_person_id": wang_zong["id"]},
        )
        assert merged.status_code == 200
        assert "喜欢乌龙茶" in merged.json()["facts"]
