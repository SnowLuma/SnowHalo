#pragma once
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <map>
#include <string>
#include <vector>

namespace SnowHalo::Json {

enum class Kind { Null, Bool, Number, String, Array, Object };

struct Value {
    Kind kind = Kind::Null;
    bool boolVal = false;
    double numVal = 0.0;
    std::string strVal;
    std::vector<Value> arrVal;
    std::map<std::string, Value> objVal;

    const Value* Get(const std::string& key) const {
        if (kind != Kind::Object) return nullptr;
        auto it = objVal.find(key);
        return it == objVal.end() ? nullptr : &it->second;
    }

    std::string Str(const std::string& key, const std::string& fallback = {}) const {
        auto v = Get(key);
        return v && v->kind == Kind::String ? v->strVal : fallback;
    }

    bool Bool(const std::string& key, bool fallback = false) const {
        auto v = Get(key);
        if (!v) return fallback;
        if (v->kind == Kind::Bool) return v->boolVal;
        if (v->kind == Kind::Number) return v->numVal != 0.0;
        return fallback;
    }

    int Int(const std::string& key, int fallback = 0) const {
        auto v = Get(key);
        return v && v->kind == Kind::Number ? static_cast<int>(v->numVal) : fallback;
    }
};

class Parser {
    const std::string& s_;
    size_t pos_ = 0;

    void SkipWs() {
        while (pos_ < s_.size()) {
            unsigned char c = static_cast<unsigned char>(s_[pos_]);
            if (c == ' ' || c == '\t' || c == '\r' || c == '\n') { ++pos_; continue; }
            if (c == '/' && pos_ + 1 < s_.size() && s_[pos_ + 1] == '/') {
                pos_ += 2;
                while (pos_ < s_.size() && s_[pos_] != '\n') ++pos_;
                continue;
            }
            if (c == '/' && pos_ + 1 < s_.size() && s_[pos_ + 1] == '*') {
                pos_ += 2;
                while (pos_ + 1 < s_.size() && !(s_[pos_] == '*' && s_[pos_ + 1] == '/')) ++pos_;
                if (pos_ + 1 < s_.size()) pos_ += 2;
                continue;
            }
            break;
        }
    }

    bool Consume(char ch) {
        SkipWs();
        if (pos_ < s_.size() && s_[pos_] == ch) { ++pos_; return true; }
        return false;
    }

    static void AppendUtf8(std::string& out, uint32_t cp) {
        if (cp <= 0x7F) {
            out.push_back(static_cast<char>(cp));
        } else if (cp <= 0x7FF) {
            out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        } else if (cp <= 0xFFFF) {
            out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        } else {
            out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        }
    }

    bool ParseString(std::string& out) {
        if (!Consume('"')) return false;
        out.clear();
        while (pos_ < s_.size()) {
            char c = s_[pos_++];
            if (c == '"') return true;
            if (c == '\\') {
                if (pos_ >= s_.size()) return false;
                char esc = s_[pos_++];
                switch (esc) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    if (pos_ + 4 > s_.size()) return false;
                    uint32_t cp = static_cast<uint32_t>(std::strtoul(s_.substr(pos_, 4).c_str(), nullptr, 16));
                    pos_ += 4;
                    if (cp >= 0xD800 && cp <= 0xDBFF && pos_ + 6 <= s_.size() && s_[pos_] == '\\' && s_[pos_ + 1] == 'u') {
                        uint32_t low = static_cast<uint32_t>(std::strtoul(s_.substr(pos_ + 2, 4).c_str(), nullptr, 16));
                        if (low >= 0xDC00 && low <= 0xDFFF) {
                            pos_ += 6;
                            cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                        }
                    }
                    AppendUtf8(out, cp);
                    break;
                }
                default: out.push_back(esc); break;
                }
            } else {
                out.push_back(c);
            }
        }
        return false;
    }

public:
    explicit Parser(const std::string& s) : s_(s) {
        if (s_.size() >= 3 && static_cast<unsigned char>(s_[0]) == 0xEF &&
            static_cast<unsigned char>(s_[1]) == 0xBB && static_cast<unsigned char>(s_[2]) == 0xBF) {
            pos_ = 3;
        }
    }

    bool ParseValue(Value& out) {
        SkipWs();
        if (pos_ >= s_.size()) return false;
        char c = s_[pos_];
        if (c == '"') {
            out = Value{};
            out.kind = Kind::String;
            return ParseString(out.strVal);
        }
        if (c == '{') {
            out = Value{};
            out.kind = Kind::Object;
            ++pos_;
            if (Consume('}')) return true;
            while (true) {
                std::string key;
                if (!ParseString(key)) return false;
                if (!Consume(':')) return false;
                Value val;
                if (!ParseValue(val)) return false;
                out.objVal[std::move(key)] = std::move(val);
                if (Consume(',')) {
                    SkipWs();
                    if (pos_ < s_.size() && s_[pos_] == '}') { ++pos_; return true; }
                    continue;
                }
                return Consume('}');
            }
        }
        if (c == '[') {
            out = Value{};
            out.kind = Kind::Array;
            ++pos_;
            if (Consume(']')) return true;
            while (true) {
                Value item;
                if (!ParseValue(item)) return false;
                out.arrVal.push_back(std::move(item));
                if (Consume(',')) {
                    SkipWs();
                    if (pos_ < s_.size() && s_[pos_] == ']') { ++pos_; return true; }
                    continue;
                }
                return Consume(']');
            }
        }
        if (s_.compare(pos_, 4, "true") == 0) { pos_ += 4; out = Value{}; out.kind = Kind::Bool; out.boolVal = true; return true; }
        if (s_.compare(pos_, 5, "false") == 0) { pos_ += 5; out = Value{}; out.kind = Kind::Bool; out.boolVal = false; return true; }
        if (s_.compare(pos_, 4, "null") == 0) { pos_ += 4; out = Value{}; out.kind = Kind::Null; return true; }
        if (c == '-' || std::isdigit(static_cast<unsigned char>(c))) {
            char* end = nullptr;
            double v = std::strtod(s_.c_str() + pos_, &end);
            if (end == s_.c_str() + pos_) return false;
            pos_ = static_cast<size_t>(end - s_.c_str());
            out = Value{};
            out.kind = Kind::Number;
            out.numVal = v;
            return true;
        }
        return false;
    }
};

inline bool Parse(const std::string& text, Value& root) {
    Parser p(text);
    return p.ParseValue(root);
}

} // namespace SnowHalo::Json
