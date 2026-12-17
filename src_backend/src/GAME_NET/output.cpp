#include "output.hpp"
namespace game_def {
    WireText OutputCursor::next() {
        const auto& message = *frames->at(index);
        const bool paged = message.bytes > MAX_MESSAGE_BYTES;
        if (!paged && message.parts.size() == 1 && message.parts.front().text->size() == message.bytes) {
            ++index;
            return message.parts.front().text;
        }
        // JSON source has already escaped control bytes. Re-escaping doubles size at most.
        constexpr std::size_t FRAGMENT_BYTES = 3800;
        const auto limit = paged ? FRAGMENT_BYTES : message.bytes;
        std::string fragment;
        fragment.reserve(limit);
        while (part < message.parts.size() && fragment.size() < limit) {
            const auto& slice = message.parts[part];
            auto end = std::min(slice.length, offset + limit - fragment.size());
            const bool partial = end != slice.length;
            while (end < slice.length && (static_cast<unsigned char>((*slice.text)[end]) & 0xc0) == 0x80)
                --end;
            fragment.append(*slice.text, offset, end - offset);
            offset = end;
            if (partial) break;
            ++part;
            offset = 0;
        }
        const bool last = part == message.parts.size();
        if (paged) {
            auto bytes = message.page_prefix;
            bytes += R"(,"index":)";
            bytes += std::to_string(page++);
            bytes += last ? R"(,"last":true,"fragment":)" : R"(,"last":false,"fragment":)";
            bytes += Json(std::move(fragment)).dump();
            bytes += '}';
            fragment = std::move(bytes);
        }
        if (last) {
            ++index;
            part = offset = page = 0;
        }
        if (fragment.size() > MAX_MESSAGE_BYTES) throw std::length_error("page exceeds wire limit");
        return std::make_shared<const std::string>(std::move(fragment));
    }

} // namespace game_def
