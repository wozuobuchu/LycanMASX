#include "websocket_handshake.hpp"

#include <algorithm>
#include <boost/beast/core/string.hpp>
#include <curl/urlapi.h>
#include <drogon/utils/Utilities.h>
#include <memory>
#include <set>
#include <string>
#include <string_view>

namespace game_net::detail {
    namespace {
        bool valid_host(std::string_view host) {
            if (host.empty() || host.find_first_of("/\\?#@, \t") != host.npos) return false;
            // Parse the authority (including IPv6 literals and ports) without DNS or network I/O.
            std::unique_ptr<CURLU, decltype(&curl_url_cleanup)> url(curl_url(), curl_url_cleanup);
            return url && curl_url_set(url.get(), CURLUPART_URL, ("http://" + std::string(host)).c_str(), CURLU_DISALLOW_USER) == CURLUE_OK;
        }

        bool valid_origin(std::string_view value) {
            if (value == "null") return true;
            // A serialized origin has a scheme and authority. RFC 6454 permits a space-separated list.
            do {
                const auto space = value.find(' ');
                const auto origin = value.substr(0, space);
                const auto separator = origin.find("://");
                if (separator == origin.npos || separator == 0 || !valid_host(origin.substr(separator + 3))) return false;
                constexpr std::string_view LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
                const auto scheme = origin.substr(0, separator);
                if (LETTERS.find(scheme.front()) == LETTERS.npos || scheme.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+.-") != scheme.npos) return false;
                if (space == value.npos) return true;
                value.remove_prefix(space + 1);
            } while (!value.empty());
            return false;
        }

        constexpr bool is_token(std::string_view value) noexcept {
            constexpr std::string_view PUNCTUATION = "!#$%&'*+-.^_`|~";
            return !value.empty() && std::all_of(value.begin(), value.end(), [&](char c) {
                return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || PUNCTUATION.find(c) != PUNCTUATION.npos;
            });
        }

        constexpr std::string_view trim(std::string_view value) noexcept {
            const auto start = value.find_first_not_of(" \t");
            if (start == value.npos) return {};
            return value.substr(start, value.find_last_not_of(" \t") - start + 1);
        }

        constexpr std::string_view take_part(std::string_view& rest, char separator) noexcept {
            const auto end = rest.find(separator);
            const auto item = trim(rest.substr(0, end));
            rest.remove_prefix(end == rest.npos ? rest.size() : end + 1);
            return item;
        }

        bool valid_list(std::string_view rest, auto validate) {
            bool found = false;
            while (!rest.empty()) {
                const auto item = take_part(rest, ',');
                if (item.empty()) continue;
                if (!validate(item)) return false;
                found = true;
            }
            return found;
        }

        bool valid_extension(std::string_view offer) {
            if (offer.ends_with(';') || !is_token(take_part(offer, ';'))) return false;
            while (!offer.empty()) {
                auto param = take_part(offer, ';');
                const auto equal = param.find('=');
                if (!is_token(trim(param.substr(0, equal)))) return false;
                if (equal == param.npos) continue;
                auto value = trim(param.substr(equal + 1));
                if (value.size() >= 2 && value.front() == '"' && value.back() == '"') {
                    // RFC 6455 requires the unescaped quoted parameter to be a token.
                    value = value.substr(1, value.size() - 2);
                    if (value.empty()) return false;
                    while (!value.empty()) {
                        if (value.front() == '\\') value.remove_prefix(1);
                        if (!is_token(value.substr(0, 1))) return false;
                        value.remove_prefix(1);
                    }
                } else if (!is_token(value))
                    return false;
            }
            return true;
        }

    } // namespace

    bool valid_websocket_handshake(const drogon::HttpRequest& request) {
        const auto& headers = request.headers();
        if (request.method() != drogon::Get || request.isHead() || request.version() != drogon::Version::kHttp11 ||
            request.getOriginalPath() != GAME_WEBSOCKET_PATH || !request.query().empty() || headers.contains("transfer-encoding") ||
            headers.contains("expect") || request.getHeader("sec-websocket-version") != "13" ||
            !boost::beast::iequals(request.getHeader("upgrade"), "websocket") || !valid_host(request.getHeader("host"))) return false;
        if (headers.contains("content-length")) {
            const auto& length = request.getHeader("content-length");
            if (length.empty() || length.find_first_not_of('0') != length.npos) return false;
        }
        bool upgrade = false;
        if (!valid_list(request.getHeader("connection"), [&](std::string_view item) {
                upgrade |= boost::beast::iequals(item, "upgrade");
                return is_token(item);
            }) ||
            !upgrade) return false;
        if (headers.contains("origin") && !valid_origin(request.getHeader("origin"))) return false;
        std::set<std::string_view> protocols;
        if (headers.contains("sec-websocket-protocol") && !valid_list(request.getHeader("sec-websocket-protocol"), [&](auto item) { return is_token(item) && protocols.insert(item).second; })) return false;
        if (headers.contains("sec-websocket-extensions") && !valid_list(request.getHeader("sec-websocket-extensions"), valid_extension)) return false;
        const auto& key = request.getHeader("sec-websocket-key");
        if (key.size() != 24) return false;
        const auto nonce = drogon::utils::base64Decode(key);
        return nonce.size() == 16 && drogon::utils::base64Encode(nonce) == key;
    }
} // namespace game_net::detail
